import type { HardhatEthers, HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import {
  ATTEST_PERMIT_TYPES,
  type AttestPermitData,
  type EncryptedIdentityAttributeHandles,
  getAttestConsentDigest,
  getAttestPermitDomain,
  getAttestPermitMessage,
} from "../../src/index.js";
import type { IdentityRegistry } from "../../typechain-types/index.js";
import { type Encryptor, encryptIdentityAttributes } from "./encrypted-inputs.js";

type PermitOptions = {
  proofSetHash?: `0x${string}`;
  policyVersion?: number;
  deadline?: bigint;
  consentDigest?: `0x${string}`;
};

/**
 * Signs an `AttestPermit` for exactly `encryptedAttributes`, the way a registrar
 * backend does with the package helpers. It never sees attribute values.
 */
export const EMPTY_CONSENT_DIGEST = getAttestConsentDigest({
  v: 0,
  r: `0x${"0".repeat(64)}`,
  s: `0x${"0".repeat(64)}`,
  attributeMask: 0,
  deadline: 0,
});

export async function signAttestPermit(
  ethers: HardhatEthers,
  {
    registry,
    registrar,
    userAddress,
    encryptedAttributes,
    proofSetHash = ethers.ZeroHash as `0x${string}`,
    policyVersion = 1,
    deadline,
    consentDigest = EMPTY_CONSENT_DIGEST,
  }: PermitOptions & {
    registry: Pick<IdentityRegistry, "getAddress" | "nonces">;
    registrar: HardhatEthersSigner;
    userAddress: string;
    encryptedAttributes: EncryptedIdentityAttributeHandles;
  },
): Promise<AttestPermitData> {
  const { chainId } = await ethers.provider.getNetwork();
  const latest = await ethers.provider.getBlock("latest");
  const permitDeadline = deadline ?? BigInt((latest?.timestamp ?? 0) + 3600);

  const message = getAttestPermitMessage({
    user: userAddress as `0x${string}`,
    encryptedAttributes,
    proofSetHash,
    consentDigest,
    policyVersion,
    nonce: await registry.nonces(userAddress),
    deadline: permitDeadline,
  });
  const signature = await registrar.signTypedData(
    getAttestPermitDomain(Number(chainId), await registry.getAddress()),
    { AttestPermit: [...ATTEST_PERMIT_TYPES.AttestPermit] },
    message,
  );
  const { v, r, s } = ethers.Signature.from(signature);

  return { proofSetHash, consentDigest, policyVersion, deadline: Number(permitDeadline), v, r, s };
}

/**
 * Runs the attestation flow: the registrar encrypts the attributes for the user and
 * signs a permit for those ciphertexts, then the user submits both from their wallet.
 */
export async function attestIdentity(
  ethers: HardhatEthers,
  encryptor: Encryptor,
  {
    registry,
    registrar,
    user,
    complianceLevel,
    isBlacklisted,
    ...permitOptions
  }: PermitOptions & {
    registry: IdentityRegistry;
    registrar: HardhatEthersSigner;
    user: HardhatEthersSigner;
    complianceLevel: number;
    isBlacklisted: boolean;
  },
) {
  const encryptedAttributes = await encryptIdentityAttributes(encryptor, {
    contractAddress: await registry.getAddress(),
    userAddress: user.address,
    complianceLevel,
    isBlacklisted,
  });
  const permit = await signAttestPermit(ethers, {
    registry,
    registrar,
    userAddress: user.address,
    encryptedAttributes,
    ...permitOptions,
  });
  const tx = await registry
    .connect(user)
    .attestWithPermit(permit, 0, ethers.ZeroHash, ethers.ZeroHash, 0, 0, encryptedAttributes);

  return { tx, permit, encryptedAttributes };
}
