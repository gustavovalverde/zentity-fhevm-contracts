import hre from "hardhat";
import IdentityRegistryMirrorUpgrade from "../ignition/modules/IdentityRegistryMirrorUpgrade.js";
import { readManifest, writeManifest } from "./deployment-manifest.js";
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
if (ethers.getAddress(await mirror.owner()) !== signer.address) {
  throw new Error(`Mirror proxy ${record.address} is owned by a different account`);
}

const { implementation } = await ignition.deploy(IdentityRegistryMirrorUpgrade, {
  deploymentId: `${network}-mirror-generations-v1`,
  parameters: { IdentityRegistryMirrorUpgrade: { proxy: record.address } },
  displayUi: true,
});
const implementationAddress = await implementation.getAddress();
await assertMirrorGenerationRelease(
  connection,
  record.address,
  implementationAddress,
  await ethers.provider.getBlockNumber(),
);
record.implementationAddress = implementationAddress;
console.log(`Updated ${writeManifest(manifest)} for mirror proxy ${record.address}`);
