import { existsSync } from "node:fs";
import { type IgnitionModule, status } from "@nomicfoundation/ignition-core";
import Confidential from "../ignition/modules/Confidential.js";
import ConfidentialRelease from "../ignition/modules/ConfidentialRelease.js";
import IdentityRegistryMirror from "../ignition/modules/IdentityRegistryMirror.js";
import IdentityRegistryMirrorUpgrade from "../ignition/modules/IdentityRegistryMirrorUpgrade.js";
import { chainIdByNetwork, contractNames, type NetworkName } from "../src/contract-names.js";
import {
  type DeploymentManifest,
  ignitionDeploymentDir,
  ignitionFutureIds,
  mirrorUpgradeDeploymentId,
  readManifest,
  sepoliaReleaseId,
} from "./deployment-manifest.js";

function futureIds(module: IgnitionModule): string[] {
  return [
    ...Array.from(module.futures, (future) => future.id),
    ...Array.from(module.submodules).flatMap(futureIds),
  ];
}

async function completedJournal(network: NetworkName, id: string, modules: IgnitionModule[]) {
  const directory = ignitionDeploymentDir(id);
  if (!existsSync(directory)) {
    return null;
  }

  const deployment = await status(directory);
  if (deployment.chainId !== chainIdByNetwork[network]) {
    throw new Error(`Ignition journal ${directory} belongs to chain ${deployment.chainId}`);
  }
  const successful = new Set(deployment.successful);
  const incomplete = new Set([
    ...modules.flatMap(futureIds).filter((futureId) => !successful.has(futureId)),
    ...deployment.started,
    ...[...deployment.failed, ...deployment.held, ...deployment.timedOut].map(
      ({ futureId }) => futureId,
    ),
  ]);
  if (incomplete.size > 0) {
    throw new Error(
      `Incomplete Ignition journal ${directory}: ${[...incomplete].sort().join(", ")}`,
    );
  }
  return deployment;
}

export async function deploymentManifestFromJournal(
  network: NetworkName,
): Promise<DeploymentManifest | null> {
  const chainId = chainIdByNetwork[network];
  const initial =
    network === "localhost"
      ? await completedJournal(network, `chain-${chainId}`, [Confidential, IdentityRegistryMirror])
      : network === "sepolia"
        ? await completedJournal(network, sepoliaReleaseId, [ConfidentialRelease])
        : null;
  const upgrade =
    network === "localhost" || network === "baseSepolia"
      ? await completedJournal(network, mirrorUpgradeDeploymentId(network), [
          IdentityRegistryMirrorUpgrade,
        ])
      : null;
  if (!initial && !upgrade) {
    return null;
  }

  const published = readManifest(network);
  const contracts: DeploymentManifest["contracts"] = initial ? {} : { ...published?.contracts };
  for (const name of contractNames) {
    const id = ignitionFutureIds[name];
    const deployed = initial?.contracts[id];
    if (deployed) {
      const implementation = initial?.contracts[`${id}_Implementation`];
      if ((name === "IdentityRegistry" || name === "IdentityRegistryMirror") && !implementation) {
        throw new Error(`Missing implementation for ${name} in the ${network} journal`);
      }
      contracts[name] = {
        address: deployed.address,
        implementationAddress: implementation?.address,
      };
    }
  }

  if (upgrade) {
    const futures = IdentityRegistryMirrorUpgrade.results;
    const proxy = upgrade.contracts[futures.proxy.id];
    const implementation = upgrade.contracts[futures.implementation.id];
    const original = contracts.IdentityRegistryMirror?.address;
    if (!proxy || !implementation || proxy.address.toLowerCase() !== original?.toLowerCase()) {
      throw new Error(`Mirror upgrade journal does not match the existing ${network} proxy`);
    }
    contracts.IdentityRegistryMirror = {
      address: proxy.address,
      implementationAddress: implementation.address,
    };
  }

  return { network, chainId, contracts };
}
