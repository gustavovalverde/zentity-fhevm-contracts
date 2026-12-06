import { existsSync } from "node:fs";
import { type IgnitionModule, status } from "@nomicfoundation/ignition-core";
import Confidential from "../ignition/modules/Confidential.js";
import ConfidentialRelease from "../ignition/modules/ConfidentialRelease.js";
import IdentityRegistryMirror from "../ignition/modules/IdentityRegistryMirror.js";
import { chainIdByNetwork, contractNames, type NetworkName } from "../src/contract-names.js";
import {
  type DeploymentManifest,
  ignitionDeploymentDir,
  ignitionFutureIds,
} from "./deployment-manifest.js";

function futureIds(module: IgnitionModule): string[] {
  return [
    ...Array.from(module.futures, (future) => future.id),
    ...Array.from(module.submodules).flatMap(futureIds),
  ];
}

export async function deploymentManifestFromJournal(
  network: NetworkName,
): Promise<DeploymentManifest | null> {
  const modules =
    network === "localhost"
      ? [Confidential, IdentityRegistryMirror]
      : network === "sepolia"
        ? [ConfidentialRelease]
        : [];
  const directory = ignitionDeploymentDir(network);
  if (!modules.length || !existsSync(directory)) {
    return null;
  }

  const deployment = await status(directory);
  if (deployment.chainId !== chainIdByNetwork[network]) {
    throw new Error(`Ignition journal ${directory} belongs to chain ${deployment.chainId}`);
  }
  const successful = new Set(deployment.successful);
  const incomplete = new Set([
    ...modules.flatMap(futureIds).filter((id) => !successful.has(id)),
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

  const contracts: DeploymentManifest["contracts"] = {};
  for (const name of contractNames) {
    const id = ignitionFutureIds[name];
    const deployed = deployment.contracts[id];
    if (deployed) {
      const implementation = deployment.contracts[`${id}_Implementation`];
      if ((name === "IdentityRegistry" || name === "IdentityRegistryMirror") && !implementation) {
        throw new Error(`Missing implementation for ${name} in ${directory}`);
      }
      contracts[name] = {
        address: deployed.address,
        implementationAddress: implementation?.address,
      };
    }
  }
  return { network, chainId: chainIdByNetwork[network], contracts };
}
