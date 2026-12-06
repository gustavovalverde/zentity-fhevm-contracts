/**
 * @title x402 Compliance Check Tests
 * @notice Simulates x402 facilitator verifying compliance before payment settlement
 */

import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import { expect } from "chai";
import { network } from "hardhat";
import type { IdentityRegistry, MockFacilitator } from "../../typechain-types/index.js";
import { attestIdentity } from "../utils/attestation.js";
import type { Handle } from "../utils/encrypted-inputs.js";

const { ethers, fhevm } = await network.create();

describe("x402 Compliance Oracle", () => {
  let registry: IdentityRegistry;
  let facilitator: MockFacilitator;

  let owner: HardhatEthersSigner;
  let registrar: HardhatEthersSigner;
  let compliantUser: HardhatEthersSigner;
  let nonCompliantUser: HardhatEthersSigner;

  async function attestUser(user: HardhatEthersSigner, complianceLevel: number) {
    await attestIdentity(ethers, fhevm.client, {
      registry,
      registrar,
      user,
      complianceLevel,
      isBlacklisted: false,
    });
  }

  async function settlementResult(payer: HardhatEthersSigner) {
    return fhevm.helpers.decryptBool({
      ebool: (await facilitator.settlementResults(payer.address)) as Handle,
      contractAddress: await facilitator.getAddress(),
      userAddress: owner.address,
    });
  }

  before(async () => {
    [owner, registrar, compliantUser, nonCompliantUser] = await ethers.getSigners();

    // Deploy registry via UUPS proxy
    const regFactory = await ethers.getContractFactory("IdentityRegistry");
    const regImpl = await regFactory.deploy();
    await regImpl.waitForDeployment();

    const proxyFactory = await ethers.getContractFactory("ERC1967Proxy");
    const initData = regFactory.interface.encodeFunctionData("initialize", [owner.address]);
    const proxy = await proxyFactory.deploy(await regImpl.getAddress(), initData);
    await proxy.waitForDeployment();

    registry = await ethers.getContractAt("IdentityRegistry", await proxy.getAddress());
    await registry.connect(owner).setRegistrar(registrar.address, true);

    // Deploy mock facilitator (requires compliance level >= 2)
    const facFactory = await ethers.getContractFactory("MockFacilitator");
    facilitator = await facFactory.deploy(await registry.getAddress(), 2);
    await facilitator.waitForDeployment();

    // Authorize the facilitator as a policy contract
    await registry.connect(owner).setAuthorizedPolicy(await facilitator.getAddress(), true);

    // Attest users: compliant (level 3) and non-compliant (level 1)
    await attestUser(compliantUser, 3);
    await attestUser(nonCompliantUser, 1);
  });

  it("should verify compliant user via facilitator", async () => {
    await expect(facilitator.connect(owner).settleWithCompliance(compliantUser.address))
      .to.emit(facilitator, "SettlementAttempted")
      .withArgs(compliantUser.address);

    expect(await settlementResult(compliantUser)).to.be.true;
  });

  it("should reject non-compliant user via facilitator", async () => {
    await facilitator.connect(owner).settleWithCompliance(nonCompliantUser.address);

    expect(await settlementResult(nonCompliantUser)).to.be.false;
  });

  it("should reject non-attested wallet", async () => {
    const unknown = (await ethers.getSigners())[5];
    await expect(
      facilitator.connect(owner).settleWithCompliance(unknown.address),
    ).to.be.revertedWithCustomError(registry, "NotAttested");
  });

  it("should work with isAttested pre-check (free view call)", async () => {
    // x402 facilitators can do a cheap pre-check before the FHE operation
    expect(await registry.isAttested(compliantUser.address)).to.be.true;
    const unknown = (await ethers.getSigners())[5];
    expect(await registry.isAttested(unknown.address)).to.be.false;
  });
});
