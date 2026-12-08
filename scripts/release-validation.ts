import hre from "hardhat";
import type { NetworkConnection } from "hardhat/types/network";
import type { ContractName } from "../src/contract-names.js";

const implementationSlot = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

const permitType =
  "AttestPermit(address user,bytes32 complianceLevelHandle,bytes32 isBlacklistedHandle,bytes32 proofSetHash,bytes32 consentDigest,uint32 policyVersion,uint256 nonce,uint256 deadline)";

type ProxyName = "IdentityRegistry" | "IdentityRegistryMirror";

export async function assertReleaseRuntime(
  { ethers }: NetworkConnection,
  name: ContractName,
  address: string,
  blockTag: number,
  immutableAddress?: string,
): Promise<void> {
  const artifact = await hre.artifacts.readArtifact(name);
  const immutableReferences = Object.values(artifact.immutableReferences ?? {}).flat();
  let expected = artifact.deployedBytecode.toLowerCase();
  for (const { start, length } of immutableReferences) {
    if (!immutableAddress) {
      throw new Error(`Missing expected immutable for ${name}`);
    }
    const offset = 2 + start * 2;
    const value = ethers.zeroPadValue(immutableAddress, length).slice(2).toLowerCase();
    expected = expected.slice(0, offset) + value + expected.slice(offset + length * 2);
  }
  const actual = await ethers.provider.getCode(address, blockTag);
  // Hardhat's build profiles can produce distinct Solidity CBOR metadata for
  // identical executable bytecode. The last two bytes encode the trailer size.
  const trailerLength = (Number.parseInt(expected.slice(-4), 16) + 2) * 2;
  if (
    actual.length !== expected.length ||
    actual.slice(-4) !== expected.slice(-4) ||
    actual.slice(0, -trailerLength).toLowerCase() !== expected.slice(0, -trailerLength)
  ) {
    throw new Error(`${name} at ${address} does not match the release runtime`);
  }
}

export async function readProxyImplementation(
  { ethers }: NetworkConnection,
  proxy: string,
  blockTag: number,
): Promise<string> {
  const word = await ethers.provider.getStorage(proxy, implementationSlot, blockTag);
  const implementation = ethers.getAddress(ethers.dataSlice(word, 12));
  if (implementation === ethers.ZeroAddress) {
    throw new Error(`Missing ERC-1967 implementation at ${proxy}`);
  }
  return implementation;
}

export async function assertProxyRelease(
  connection: NetworkConnection,
  name: ProxyName,
  proxy: string,
  expectedImplementation: string | undefined,
  blockTag: number,
): Promise<void> {
  const { ethers } = connection;
  const implementation = await readProxyImplementation(connection, proxy, blockTag);
  if (!expectedImplementation || implementation !== ethers.getAddress(expectedImplementation)) {
    throw new Error(
      `${name} proxy points to ${implementation}, expected ${expectedImplementation ?? "a release implementation in the manifest"}`,
    );
  }
  // UUPS embeds its own address. Exact runtime comparison also covers behavior
  // without a view getter, including consent verification and the emitted log topic.
  await assertReleaseRuntime(connection, name, implementation, blockTag, implementation);
  console.log(`  ${name} implementation: ${implementation}`);
}

export async function assertRegistryPermitRelease(
  connection: NetworkConnection,
  proxy: string,
  expectedImplementation: string | undefined,
  chainId: bigint,
  blockTag: number,
): Promise<void> {
  const { ethers } = connection;
  const registry = await ethers.getContractAt("IdentityRegistry", proxy);
  const [typeHash, domain] = await Promise.all([
    registry.ATTEST_PERMIT_TYPEHASH({ blockTag }),
    registry.eip712Domain({ blockTag }),
  ]);
  if (
    domain.name !== "ZentityIdentityRegistry" ||
    domain.version !== "3" ||
    domain.chainId !== chainId ||
    ethers.getAddress(domain.verifyingContract) !== ethers.getAddress(proxy)
  ) {
    throw new Error(
      `IdentityRegistry EIP-712 domain is ${domain.name} version ${domain.version} for chain ${domain.chainId} at ${domain.verifyingContract}, expected ZentityIdentityRegistry version 3 for chain ${chainId} at ${proxy}`,
    );
  }
  if (typeHash !== ethers.id(permitType)) {
    throw new Error(`IdentityRegistry has unexpected ATTEST_PERMIT_TYPEHASH ${typeHash}`);
  }
  const topic = registry.interface.getEvent("IdentityAttested")?.topicHash;
  if (
    topic !== ethers.id("IdentityAttested(address,uint256,bytes32)") ||
    !registry.interface.getError("InvalidPermitConsent")
  ) {
    throw new Error("IdentityRegistry release ABI lacks the permit event or consent digest error");
  }
  await assertProxyRelease(connection, "IdentityRegistry", proxy, expectedImplementation, blockTag);
}

export async function assertMirrorGenerationRelease(
  connection: NetworkConnection,
  proxy: string,
  expectedImplementation: string | undefined,
  blockTag: number,
): Promise<void> {
  const { ethers } = connection;
  const mirror = await ethers.getContractAt("IdentityRegistryMirror", proxy);
  await mirror
    .currentComplianceGeneration(ethers.ZeroAddress, { blockTag })
    .catch((error: unknown) => {
      throw new Error(
        `IdentityRegistryMirror currentComplianceGeneration is unavailable at ${proxy}`,
        { cause: error },
      );
    });
  await assertProxyRelease(
    connection,
    "IdentityRegistryMirror",
    proxy,
    expectedImplementation,
    blockTag,
  );
}
