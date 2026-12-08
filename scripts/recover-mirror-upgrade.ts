import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { status } from "@nomicfoundation/ignition-core";
import hre from "hardhat";
import IdentityRegistryMirrorUpgrade from "../ignition/modules/IdentityRegistryMirrorUpgrade.js";
import { ignitionDeploymentDir } from "./deployment-manifest.js";

const upgradeFutureId = `${IdentityRegistryMirrorUpgrade.results.proxy.id}.upgradeToAndCall`;

interface JournalEntry {
  type: string;
  futureId?: string;
  contractAddress?: string;
  from?: string;
  args?: string[];
}

export async function recoverUnsubmittedMirrorUpgrade(
  deploymentId: string,
  chainId: number,
  proxy: string,
  signer: string,
) {
  const directory = ignitionDeploymentDir(deploymentId);
  const journal = join(directory, "journal.jsonl");
  if (!existsSync(journal)) return;

  const deployment = await status(directory);
  if (!deployment.started.includes(upgradeFutureId)) return;
  if (deployment.chainId !== chainId) {
    throw new Error(
      `Mirror upgrade journal belongs to chain ${deployment.chainId}, expected ${chainId}`,
    );
  }

  const entries = readFileSync(journal, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as JournalEntry)
    .filter(({ futureId }) => futureId === upgradeFutureId);

  // The initializer precedes even the request for a network interaction.
  if (
    entries.some(({ type }) => type !== "CALL_EXECUTION_STATE_INITIALIZE" && type !== "WIPE_APPLY")
  ) {
    throw new Error(
      `Refusing to clear ${upgradeFutureId}: a network interaction or later state is recorded`,
    );
  }
  const active = entries.slice(entries.findLastIndex(({ type }) => type === "WIPE_APPLY") + 1);
  const [call] = active;
  const implementation =
    deployment.contracts[IdentityRegistryMirrorUpgrade.results.implementation.id];
  if (
    active.length !== 1 ||
    !implementation ||
    call?.contractAddress?.toLowerCase() !== proxy.toLowerCase() ||
    call?.from?.toLowerCase() !== signer.toLowerCase() ||
    call?.args?.length !== 2 ||
    call.args[0]?.toLowerCase() !== implementation.address.toLowerCase() ||
    call.args[1] !== "0x"
  ) {
    throw new Error(`Unsubmitted ${upgradeFutureId} does not match the current mirror upgrade`);
  }

  await hre.tasks.getTask(["ignition", "wipe"]).run({
    deploymentId,
    futureId: upgradeFutureId,
  });
}
