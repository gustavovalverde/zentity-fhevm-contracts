import { readFileSync } from "node:fs";
import { join } from "node:path";
import hre from "hardhat";
import {
  type ContractName,
  chainIdByNetwork,
  confidentialContractNames,
  contractNames,
  isNetworkName,
  mirrorContractNames,
  type NetworkName,
} from "../src/contract-names.js";
import { manifestPath, readManifest, rootDir } from "./deployment-manifest.js";
import {
  assertMirrorGenerationRelease,
  assertRegistryPermitRelease,
  assertReleaseRuntime,
} from "./release-validation.js";

import { expectedSepoliaRoles } from "./sepolia-roles.js";

const LOCAL_NETWORKS = new Set<string>(["hardhat", "localhost"]);

// Live-network validation only reads, so it connects without the deployer key.
const connection = await hre.network.create(
  LOCAL_NETWORKS.has(hre.globalOptions.network) ? undefined : { override: { accounts: [] } },
);
const { ethers } = connection;

const shouldRunWriteChecks = process.env.DEPLOYMENT_VALIDATION_WRITES === "true";
const local = LOCAL_NETWORKS.has(connection.networkName);
const sepoliaRoles = connection.networkName === "sepolia" ? expectedSepoliaRoles() : null;
if (shouldRunWriteChecks && !local) {
  throw new Error("Write validation is only allowed on local Hardhat networks");
}
const block = await ethers.provider.getBlock(local ? "latest" : "finalized");
if (!block) {
  throw new Error("Deployment validation could not read its target block");
}
const blockTag = block.number;
const read = { blockTag };

type DeploymentRecord = {
  address: string;
  implementationAddress?: string;
};

type DeploymentRecords = Partial<Record<ContractName, DeploymentRecord>>;

function requireNetworkName(networkName: string): NetworkName {
  if (!isNetworkName(networkName)) {
    throw new Error(`Unsupported deployment validation network: ${networkName}`);
  }
  return networkName;
}

function getExpectedContractNames(network: NetworkName): readonly ContractName[] {
  if (LOCAL_NETWORKS.has(network)) {
    return contractNames;
  }
  if (network === "baseSepolia") {
    return mirrorContractNames;
  }
  return confidentialContractNames;
}

function requireDeploymentRecord(
  deployments: DeploymentRecords,
  contractName: ContractName,
): DeploymentRecord {
  const deployment = deployments[contractName];
  if (!deployment) {
    throw new Error(`Missing deployment artifact for ${contractName}`);
  }
  return deployment;
}

async function requireDeployedBytecode(contractName: ContractName, address: string): Promise<void> {
  const bytecode = await ethers.provider.getCode(address, blockTag);
  if (bytecode === "0x") {
    throw new Error(`${contractName} has no bytecode at ${address}`);
  }
}

async function readDeploymentRecords(
  network: NetworkName,
  expectedContractNames: readonly ContractName[],
): Promise<DeploymentRecords> {
  const manifest = readManifest(network);
  if (!manifest) {
    throw new Error(`No deployment manifest at ${manifestPath(network)}`);
  }
  const deployments: DeploymentRecords = {};

  for (const contractName of expectedContractNames) {
    const deployment = manifest.contracts[contractName];
    if (!deployment) {
      continue;
    }
    deployments[contractName] = deployment;
    await requireDeployedBytecode(contractName, deployment.address);
    console.log(`  ${contractName}: ${deployment.address}`);
  }

  for (const contractName of expectedContractNames) {
    requireDeploymentRecord(deployments, contractName);
  }

  return deployments;
}

async function validateIdentityRegistryDeployment(
  deployments: DeploymentRecords,
  network: NetworkName,
): Promise<void> {
  const registryDeployment = deployments.IdentityRegistry;
  if (!registryDeployment) {
    return;
  }

  await assertRegistryPermitRelease(
    connection,
    registryDeployment.address,
    registryDeployment.implementationAddress,
    BigInt(chainIdByNetwork[network]),
    blockTag,
  );
  const registry = await ethers.getContractAt("IdentityRegistry", registryDeployment.address);
  const owner = await registry.owner(read);
  const expectedOwner = sepoliaRoles?.owner ?? (await getDeployerAddress());
  if (ethers.getAddress(owner) !== expectedOwner) {
    throw new Error(`IdentityRegistry owner is ${owner}, expected ${expectedOwner}`);
  }
  const registrar = sepoliaRoles?.registrar ?? expectedOwner;
  if (!(await registry.registrars(registrar, read))) {
    throw new Error(`IdentityRegistry registrar is not authorized: ${registrar}`);
  }
  const rules = requireDeploymentRecord(deployments, "ComplianceRules");
  if (!(await registry.authorizedPolicies(rules.address, read))) {
    throw new Error(`ComplianceRules is not authorized on IdentityRegistry: ${rules.address}`);
  }
}

async function validateComplianceRulesDeployment(deployments: DeploymentRecords): Promise<void> {
  const rulesDeployment = deployments.ComplianceRules;
  if (!rulesDeployment) {
    return;
  }

  const registryDeployment = requireDeploymentRecord(deployments, "IdentityRegistry");
  const rules = await ethers.getContractAt("ComplianceRules", rulesDeployment.address);

  const registryAddress = await rules.identityRegistry(read);
  if (registryAddress !== ethers.getAddress(registryDeployment.address)) {
    throw new Error(
      `ComplianceRules points at ${registryAddress}, expected ${registryDeployment.address}`,
    );
  }

  await assertReleaseRuntime(
    connection,
    "ComplianceRules",
    rulesDeployment.address,
    blockTag,
    registryAddress,
  );
  const minComplianceLevel = await rules.minComplianceLevel(read);
  if (minComplianceLevel !== 1n) {
    throw new Error(`ComplianceRules minComplianceLevel is ${minComplianceLevel}, expected 1`);
  }

  const tokenDeployment = deployments.CompliantERC20;
  if (tokenDeployment) {
    const isTokenAuthorized = await rules.authorizedCallers(tokenDeployment.address, read);
    if (!isTokenAuthorized) {
      throw new Error(
        `CompliantERC20 is not authorized on ComplianceRules: ${tokenDeployment.address}`,
      );
    }
  }
}

async function validateCompliantErc20Deployment(deployments: DeploymentRecords): Promise<void> {
  const tokenDeployment = deployments.CompliantERC20;
  if (!tokenDeployment) {
    return;
  }

  const rulesDeployment = requireDeploymentRecord(deployments, "ComplianceRules");
  const token = await ethers.getContractAt("CompliantERC20", tokenDeployment.address);

  await assertReleaseRuntime(connection, "CompliantERC20", tokenDeployment.address, blockTag);
  const [tokenName, tokenSymbol, complianceChecker] = await Promise.all([
    token.name(read),
    token.symbol(read),
    token.complianceChecker(read),
  ]);

  if (tokenName !== "Zentity Token") {
    throw new Error(`CompliantERC20 name is "${tokenName}", expected "Zentity Token"`);
  }
  if (tokenSymbol !== "ZTY") {
    throw new Error(`CompliantERC20 symbol is "${tokenSymbol}", expected "ZTY"`);
  }
  if (complianceChecker !== ethers.getAddress(rulesDeployment.address)) {
    throw new Error(
      `CompliantERC20 complianceChecker is ${complianceChecker}, expected ${rulesDeployment.address}`,
    );
  }
}

/** The first account, which the Ignition modules deploy and own the contracts with. */
async function getDeployerAddress(): Promise<string> {
  const [deployer] = await ethers.getSigners();
  return deployer.address;
}

/** Base Sepolia takes its registrar from the Ignition parameters; local deployments use the deployer. */
async function getExpectedMirrorRegistrar(network: NetworkName): Promise<string> {
  if (network !== "baseSepolia") {
    return getDeployerAddress();
  }
  const parameters = JSON.parse(
    readFileSync(join(rootDir, "ignition/parameters/baseSepolia.json"), "utf8"),
  ) as { IdentityRegistryMirror?: { registrar?: string } };
  const registrar = parameters.IdentityRegistryMirror?.registrar;
  if (!registrar) {
    throw new Error("ignition/parameters/baseSepolia.json does not set the mirror registrar");
  }
  return registrar;
}

async function validateMirrorWritePath(
  mirrorAddress: string,
  registrarAddress: string,
): Promise<void> {
  const mirror = await ethers.getContractAt("IdentityRegistryMirror", mirrorAddress);
  const registrar = await ethers.getSigner(registrarAddress);
  const validationUser = (await ethers.getSigners())[8];

  if (await mirror.isAttested(validationUser.address)) {
    await mirror.connect(registrar).revokeAttestation(validationUser.address);
  }

  await mirror.connect(registrar).recordCompliance(validationUser.address, 2);
  const initialMirrorAttestationId = await mirror.currentMirrorAttestationId(
    validationUser.address,
  );

  if (!(await mirror.isAttested(validationUser.address))) {
    throw new Error("IdentityRegistryMirror did not mark the validation user as attested");
  }
  if ((await mirror.currentLevel(validationUser.address)) !== 2n) {
    throw new Error("IdentityRegistryMirror did not store compliance level 2");
  }
  if (!(await mirror.isCompliant(validationUser.address, 2))) {
    throw new Error("IdentityRegistryMirror did not satisfy the level 2 compliance threshold");
  }
  if (await mirror.isCompliant(validationUser.address, 3)) {
    throw new Error(
      "IdentityRegistryMirror incorrectly satisfied the level 3 compliance threshold",
    );
  }

  await mirror.connect(registrar).recordCompliance(validationUser.address, 4);
  const updatedMirrorAttestationId = await mirror.currentMirrorAttestationId(
    validationUser.address,
  );
  if (updatedMirrorAttestationId !== initialMirrorAttestationId) {
    throw new Error("IdentityRegistryMirror changed the attestation ID during a level update");
  }

  await mirror.connect(registrar).revokeAttestation(validationUser.address);
  if (await mirror.isAttested(validationUser.address)) {
    throw new Error("IdentityRegistryMirror did not revoke the validation user");
  }
}

async function validateIdentityRegistryMirrorDeployment(
  deployments: DeploymentRecords,
  network: NetworkName,
): Promise<void> {
  const mirrorDeployment = deployments.IdentityRegistryMirror;
  if (!mirrorDeployment) {
    return;
  }

  await assertMirrorGenerationRelease(
    connection,
    mirrorDeployment.address,
    mirrorDeployment.implementationAddress,
    blockTag,
  );
  const mirror = await ethers.getContractAt("IdentityRegistryMirror", mirrorDeployment.address);
  const expectedRegistrar = await getExpectedMirrorRegistrar(network);

  const [owner, minComplianceLevel, maxComplianceLevel, isExpectedRegistrar] = await Promise.all([
    mirror.owner(read),
    mirror.MIN_COMPLIANCE_LEVEL(read),
    mirror.MAX_COMPLIANCE_LEVEL(read),
    mirror.registrars(expectedRegistrar, read),
  ]);

  if (owner === ethers.ZeroAddress) {
    throw new Error("IdentityRegistryMirror owner is the zero address");
  }
  if (minComplianceLevel !== 1n) {
    throw new Error(
      `IdentityRegistryMirror MIN_COMPLIANCE_LEVEL is ${minComplianceLevel}, expected 1`,
    );
  }
  if (maxComplianceLevel !== 4n) {
    throw new Error(
      `IdentityRegistryMirror MAX_COMPLIANCE_LEVEL is ${maxComplianceLevel}, expected 4`,
    );
  }
  if (!isExpectedRegistrar) {
    throw new Error(`IdentityRegistryMirror registrar is not authorized: ${expectedRegistrar}`);
  }

  if (shouldRunWriteChecks) {
    await validateMirrorWritePath(mirrorDeployment.address, expectedRegistrar);
  }
}

async function runDeploymentValidation(): Promise<void> {
  const network = requireNetworkName(connection.networkName);
  const expectedContractNames = getExpectedContractNames(network);

  if ((await ethers.provider.getNetwork()).chainId !== BigInt(chainIdByNetwork[network])) {
    throw new Error(`RPC chain does not match the ${network} deployment`);
  }
  console.log(`Validating ${network} deployments at block ${blockTag}`);
  const deployments = await readDeploymentRecords(network, expectedContractNames);

  await validateIdentityRegistryDeployment(deployments, network);
  await validateComplianceRulesDeployment(deployments);
  await validateCompliantErc20Deployment(deployments);
  await validateIdentityRegistryMirrorDeployment(deployments, network);

  console.log(`Deployment validation passed for ${network}`);
}

runDeploymentValidation().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
