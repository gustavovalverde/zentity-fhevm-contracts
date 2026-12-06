/**
 * Writes the published manifest, `deployments/<network>/addresses.json`, from the Ignition
 * deployment recorded in the network's release journal under `ignition/deployments/`.
 *
 * Usage: bun scripts/consolidate-deployments.ts [network...]
 *        Defaults to every network. A network without a recorded Ignition deployment keeps its
 *        manifest. So does `hardhat`: in-process deployments are not recorded, and its manifest
 *        holds the addresses a fresh `hardhat node` gets from `bun run deploy:local`.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { chainIdByNetwork, isNetworkName, type NetworkName } from "../src/contract-names.js";
import { deploymentManifestFromJournal } from "./deployment-journal.js";
import { manifestPath, readManifest, writeManifest } from "./deployment-manifest.js";

async function consolidateNetwork(network: NetworkName): Promise<void> {
  const manifest = await deploymentManifestFromJournal(network);
  if (!manifest) {
    if (readManifest(network)) {
      console.log(`  ✓ ${manifestPath(network)} (kept)`);
    }
    return;
  }

  mkdirSync(dirname(manifestPath(network)), { recursive: true });
  const written = writeManifest(manifest);
  console.log(`  ✓ ${written}`);
}

const args = process.argv.slice(2);
const unknown = args.filter((name) => !isNetworkName(name));
if (unknown.length > 0) {
  console.error(`Unknown network(s): ${unknown.join(", ")}. Add them to chainIdByNetwork.`);
  process.exit(1);
}
const networks = (args.length > 0 ? args : Object.keys(chainIdByNetwork)) as NetworkName[];

console.log(`Consolidating deployments for: ${networks.join(", ")}`);
for (const network of networks) {
  await consolidateNetwork(network);
}
