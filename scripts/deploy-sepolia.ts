import hre from "hardhat";
import ConfidentialRelease from "../ignition/modules/ConfidentialRelease.js";
import { chainIdByNetwork } from "../src/contract-names.js";
import { sepoliaReleaseId } from "./deployment-manifest.js";
import { expectedSepoliaRoles } from "./deployment-roles.js";

const { owner, registrar } = expectedSepoliaRoles();
const { networkName, ethers, ignition } = await hre.network.create();
if (
  networkName !== "sepolia" ||
  (await ethers.provider.getNetwork()).chainId !== BigInt(chainIdByNetwork.sepolia)
) {
  throw new Error("The confidential release requires the Sepolia network");
}
const [signer] = await ethers.getSigners();
if (signer?.address !== owner) {
  throw new Error(
    `Sepolia signer ${signer?.address ?? "(unavailable)"} does not match CONFIDENTIAL_CHAIN_OWNER_ADDRESS ${owner}`,
  );
}

await ignition.deploy(ConfidentialRelease, {
  deploymentId: sepoliaReleaseId,
  parameters: { Confidential: { minter: registrar }, ConfidentialRelease: { registrar } },
  displayUi: true,
});
