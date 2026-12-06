import hre from "hardhat";
import IdentityRegistryMirrorUpgrade from "../ignition/modules/IdentityRegistryMirrorUpgrade.js";
import { deploymentManifestFromJournal } from "./deployment-journal.js";
import { mirrorUpgradeDeploymentId, readManifest, writeManifest } from "./deployment-manifest.js";
import { expectedBaseSepoliaRoles } from "./deployment-roles.js";
import { recoverUnsubmittedMirrorUpgrade } from "./recover-mirror-upgrade.js";
import { assertMirrorGenerationRelease } from "./release-validation.js";

const connection = await hre.network.create();
const { networkName: network, ethers, ignition } = connection;
if (network !== "baseSepolia" && network !== "localhost") {
  throw new Error("Mirror upgrades require the baseSepolia or localhost network");
}

const manifest = readManifest(network);
const record = manifest?.contracts.IdentityRegistryMirror;
if (!manifest || !record) {
  throw new Error(`Missing existing ${network} mirror deployment`);
}
if ((await ethers.provider.getNetwork()).chainId !== BigInt(manifest.chainId)) {
  throw new Error(`RPC chain does not match the ${network} mirror deployment`);
}

const [signer] = await ethers.getSigners();
const mirror = await ethers.getContractAt("IdentityRegistryMirror", record.address);
const expected = network === "baseSepolia" ? expectedBaseSepoliaRoles() : null;
const owner = ethers.getAddress(await mirror.owner());
if (expected && owner !== expected.owner) {
  throw new Error(`Mirror proxy owner is ${owner}, expected ${expected.owner}`);
}
if (signer?.address !== owner) {
  throw new Error(`Mirror proxy ${record.address} is owned by a different account`);
}
if (expected && !(await mirror.registrars(expected.registrar))) {
  throw new Error(`Mirror proxy registrar is not authorized: ${expected.registrar}`);
}

const deploymentId = mirrorUpgradeDeploymentId(network);
await recoverUnsubmittedMirrorUpgrade(
  deploymentId,
  manifest.chainId,
  record.address,
  signer.address,
);
await ignition.deploy(IdentityRegistryMirrorUpgrade, {
  deploymentId,
  parameters: { IdentityRegistryMirrorUpgrade: { proxy: record.address } },
  displayUi: true,
});
const upgraded = await deploymentManifestFromJournal(network);
const implementationAddress = upgraded?.contracts.IdentityRegistryMirror?.implementationAddress;
if (!upgraded || !implementationAddress) {
  throw new Error(`Missing completed ${network} mirror upgrade`);
}
await assertMirrorGenerationRelease(
  connection,
  record.address,
  implementationAddress,
  await ethers.provider.getBlockNumber(),
);
console.log(`Updated ${writeManifest(upgraded)} for mirror proxy ${record.address}`);
