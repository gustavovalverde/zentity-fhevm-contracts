import { rejects } from "node:assert/strict";
import { readFileSync } from "node:fs";
import { expect } from "chai";
import { network } from "hardhat";
import ConfidentialRelease from "../../ignition/modules/ConfidentialRelease.js";
import MirrorUpgrade from "../../ignition/modules/IdentityRegistryMirrorUpgrade.js";
import { sepoliaReleaseId } from "../../scripts/deployment-manifest.js";
import {
  assertMirrorGenerationRelease,
  assertRegistryPermitRelease,
  assertReleaseRuntime,
  readProxyImplementation,
} from "../../scripts/release-validation.js";
import { ATTEST_PERMIT_TYPES } from "../../src/index.js";

const connection = await network.create();
const { ethers, ignition } = connection;

async function deployRecordedProxy(artifactPath: string, initializer: string[]) {
  const [owner] = await ethers.getSigners();
  const artifact = JSON.parse(readFileSync(new URL(artifactPath, import.meta.url), "utf8"));
  const impl = await new ethers.ContractFactory(artifact.abi, artifact.bytecode, owner).deploy();
  const implementation = await impl.getAddress();
  const factory = await ethers.getContractFactory("ERC1967Proxy");
  const proxy = await factory.deploy(
    implementation,
    impl.interface.encodeFunctionData("initialize", initializer),
  );
  return { proxy: await proxy.getAddress(), implementation };
}

describe("Consent-bound permit release commands", () => {
  it("documents the exact exported permit fields and consent binding", () => {
    // Read the changelog, not the changeset: versioning deletes the changeset.
    const changeset = readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8");
    const fields = ATTEST_PERMIT_TYPES.AttestPermit.map(({ type, name }) => `${type} ${name}`);
    expect(changeset).to.include(`AttestPermit(${fields.join(",")})`);
    expect(changeset).to.include("consent digest");
    expect(changeset).to.include("IdentityAttested");
  });

  it("uses a separate Ignition journal for Sepolia and upgrades the existing Base mirror", () => {
    const { scripts } = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    );
    expect(scripts["deploy:sepolia"]).to.include("deploy-sepolia.ts");
    expect(sepoliaReleaseId).to.equal("sepolia-consent-permits-v3");
    expect(scripts["upgrade:base-sepolia"]).to.include("upgrade-base-mirror.ts");
  });

  it("rejects the recorded registry and validates a fresh registry and its compliance stack", async () => {
    const [owner, registrar] = await ethers.getSigners();
    const recorded = await deployRecordedProxy(
      "../../ignition/deployments/chain-11155111/artifacts/Confidential%23IdentityRegistry_Implementation.json",
      [owner.address],
    );
    const chainId = (await ethers.provider.getNetwork()).chainId;
    await rejects(
      assertRegistryPermitRelease(
        connection,
        recorded.proxy,
        recorded.implementation,
        chainId,
        await ethers.provider.getBlockNumber(),
      ),
      /version 2/,
    );

    const { identityRegistry, complianceRules, compliantErc20 } = await ignition.deploy(
      ConfidentialRelease,
      {
        parameters: {
          Confidential: { minter: registrar.address },
          ConfidentialRelease: { registrar: registrar.address },
        },
        displayUi: false,
      },
    );
    const proxy = await identityRegistry.getAddress();
    const blockTag = await ethers.provider.getBlockNumber();
    const implementation = await readProxyImplementation(connection, proxy, blockTag);
    expect(proxy).not.to.equal(recorded.proxy);
    await assertRegistryPermitRelease(connection, proxy, implementation, chainId, blockTag);
    await rejects(
      assertRegistryPermitRelease(connection, proxy, recorded.implementation, chainId, blockTag),
      /proxy points to/,
    );
    const rules = await complianceRules.getAddress();
    const token = await compliantErc20.getAddress();
    await assertReleaseRuntime(connection, "ComplianceRules", rules, blockTag, proxy);
    await assertReleaseRuntime(connection, "CompliantERC20", token, blockTag);
    expect(await identityRegistry.owner()).to.equal(owner.address);
    expect(await identityRegistry.registrars(registrar.address)).to.equal(true);
    expect(await identityRegistry.authorizedPolicies(rules)).to.equal(true);
    expect(await complianceRules.authorizedCallers(token)).to.equal(true);
    expect(await compliantErc20.complianceChecker()).to.equal(rules);
  });

  it("lets the configured registrar mint without giving the owner implicit mint authority", async () => {
    const [owner, registrar, user] = await ethers.getSigners();
    const { compliantErc20 } = await ignition.deploy(ConfidentialRelease, {
      parameters: {
        Confidential: { minter: registrar.address },
        ConfidentialRelease: { registrar: registrar.address },
      },
      displayUi: false,
    });
    const token = await ethers.getContractAt("CompliantERC20", await compliantErc20.getAddress());
    const mintId = ethers.id("first mint");
    await expect(token.connect(registrar).mint(mintId, user.address, 1n))
      .to.emit(token, "Minted")
      .withArgs(mintId, user.address, 1n);
    expect(await token.processedMints(mintId)).to.equal(
      ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [user.address, 1n]),
      ),
    );
    await expect(token.connect(registrar).mint(mintId, user.address, 1n))
      .to.be.revertedWithCustomError(token, "MintAlreadyProcessed")
      .withArgs(mintId);
    await expect(
      token.connect(owner).mint(ethers.id("owner mint"), user.address, 1n),
    ).to.be.revertedWithCustomError(token, "UnauthorizedMinter");
    expect(await token.minter()).to.equal(registrar.address);
    expect(await token.owner()).to.equal(owner.address);
    expect(await token.totalSupply()).to.equal(1n);
    await expect(token.connect(registrar).setMinter(owner.address)).to.be.revertedWithCustomError(
      token,
      "OwnableUnauthorizedAccount",
    );
    await token.connect(owner).setMinter(owner.address);
    await expect(token.connect(owner).mint(ethers.id("owner mint"), user.address, 1n)).to.emit(
      token,
      "Minted",
    );
    await expect(token.connect(owner).mint(mintId, user.address, 1n)).to.be.revertedWithCustomError(
      token,
      "MintAlreadyProcessed",
    );
    expect(await token.totalSupply()).to.equal(2n);
  });

  it("rejects the recorded mirror then upgrades that proxy and keeps its populated entry", async () => {
    const [owner, registrar, user] = await ethers.getSigners();
    const { proxy, implementation: recorded } = await deployRecordedProxy(
      "../../ignition/deployments/chain-84532/artifacts/IdentityRegistryMirror%23IdentityRegistryMirror_Implementation.json",
      [owner.address, registrar.address],
    );
    const mirror = await ethers.getContractAt("IdentityRegistryMirror", proxy);
    const writer = mirror.connect(registrar);
    await writer.recordCompliance(user.address, 3);
    const id = await mirror.currentMirrorAttestationId(user.address);
    await rejects(
      assertMirrorGenerationRelease(
        connection,
        proxy,
        recorded,
        await ethers.provider.getBlockNumber(),
      ),
      /currentComplianceGeneration is unavailable/,
    );
    const { implementation } = await ignition.deploy(MirrorUpgrade, {
      parameters: { IdentityRegistryMirrorUpgrade: { proxy } },
      displayUi: false,
    });
    const upgrade = await implementation.getAddress();
    expect(upgrade).not.to.equal(recorded);
    await assertMirrorGenerationRelease(
      connection,
      proxy,
      upgrade,
      await ethers.provider.getBlockNumber(),
    );
    expect(await mirror.currentMirrorAttestationId(user.address)).to.equal(id);
    expect(await mirror.currentLevel(user.address)).to.equal(3);
    expect(await mirror.currentComplianceGeneration(user.address)).to.equal(1n);
    await writer.recordCompliance(user.address, 3);
    await writer.revokeAttestationForGeneration(user.address, 1n);
    expect(await mirror.currentLevel(user.address)).to.equal(3);
    expect(await mirror.currentComplianceGeneration(user.address)).to.equal(2n);
  });
});
