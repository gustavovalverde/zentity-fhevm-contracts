/**
 * @title Full Integration Flow Tests
 * @notice End-to-end: permit → attest → grant → mint → transfer → revoke, with
 *         compliance carried only by the encrypted tier and blacklist flag
 */

import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import { expect } from "chai";
import { network } from "hardhat";
import { ATTR, Purpose } from "../../src/index.js";
import type { CompliantERC20, IdentityRegistry } from "../../typechain-types/index.js";
import { attestIdentity } from "../utils/attestation.js";
import { connectEncryptor, encryptTokenAmount, type Handle } from "../utils/encrypted-inputs.js";
import { testAccounts } from "../utils/test-accounts.js";

const { ethers, fhevm } = await network.create();
const encryptor = await connectEncryptor({ ethers, fhevm });

const TOKEN = 10n ** 18n;

describe("Full Integration Flow", () => {
  let registry: IdentityRegistry;
  let token: CompliantERC20;

  let complianceAddress: string;
  let tokenAddress: string;

  let owner: HardhatEthersSigner;
  let registrar: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let carol: HardhatEthersSigner;
  let releaseAccounts: () => Promise<void>;

  async function deployAll() {
    // 1. IdentityRegistry via UUPS proxy
    const regFactory = await ethers.getContractFactory("IdentityRegistry");
    const regImpl = await regFactory.deploy();
    await regImpl.waitForDeployment();

    const proxyFactory = await ethers.getContractFactory("ERC1967Proxy");
    const initData = regFactory.interface.encodeFunctionData("initialize", [owner.address]);
    const proxy = await proxyFactory.deploy(await regImpl.getAddress(), initData);
    await proxy.waitForDeployment();

    const reg = await ethers.getContractAt("IdentityRegistry", await proxy.getAddress());

    // 2. ComplianceRules
    const compFactory = await ethers.getContractFactory("ComplianceRules");
    const comp = await compFactory.deploy(await reg.getAddress(), 1);
    await comp.waitForDeployment();
    complianceAddress = await comp.getAddress();

    // Authorize ComplianceRules as a policy contract
    await (await reg.setAuthorizedPolicy(complianceAddress, true)).wait();

    // 3. CompliantERC20
    const tokFactory = await ethers.getContractFactory("CompliantERC20");
    const tok = await tokFactory.deploy(
      "Zentity Token",
      "ZTY",
      complianceAddress,
      registrar.address,
    );
    await tok.waitForDeployment();

    // Wire: token as authorized caller on ComplianceRules
    await (await comp.connect(owner).setAuthorizedCaller(await tok.getAddress(), true)).wait();

    // Add registrar
    await (await reg.connect(owner).setRegistrar(registrar.address, true)).wait();

    return { reg, tok };
  }

  async function attestUser(
    user: HardhatEthersSigner,
    complianceLevel: number,
    isBlacklisted: boolean,
  ) {
    const { tx } = await attestIdentity(ethers, encryptor, {
      registry,
      registrar,
      user,
      complianceLevel,
      isBlacklisted,
    });
    await tx.wait();
  }

  async function delegatedTransfer(
    from: HardhatEthersSigner,
    to: HardhatEthersSigner,
    requested: bigint,
    approved: bigint,
  ) {
    const approval = await encryptTokenAmount(encryptor, {
      contractAddress: tokenAddress,
      userAddress: from.address,
      amount: approved,
    });
    await token.connect(from).approveConfidential(bob.address, approval);
    const amount = await encryptTokenAmount(encryptor, {
      contractAddress: tokenAddress,
      userAddress: bob.address,
      amount: requested,
    });
    await expect(token.connect(bob).transferFromConfidential(from.address, to.address, amount))
      .to.emit(token, "Transfer")
      .withArgs(from.address, to.address);
    return fhevm.helpers.decryptUint64({
      euint64: (await token.allowance(from.address, bob.address)) as Handle,
      contractAddress: tokenAddress,
      userAddress: bob.address,
    });
  }

  async function transfer(from: HardhatEthersSigner, to: HardhatEthersSigner, amount: bigint) {
    const encryptedAmount = await encryptTokenAmount(encryptor, {
      contractAddress: tokenAddress,
      userAddress: from.address,
      amount,
    });
    await (await token.connect(from).transferConfidential(to.address, encryptedAmount)).wait();
  }

  /** Decrypted balance on a development network, where the plugin can decrypt. */
  async function balanceOf(account: HardhatEthersSigner) {
    return fhevm.helpers.decryptUint64({
      euint64: (await token.balanceOf(account.address)) as Handle,
      contractAddress: tokenAddress,
      userAddress: account.address,
    });
  }

  before(async () => {
    const accounts = await testAccounts(ethers, 5);
    [owner, registrar, alice, bob, carol] = accounts.signers;
    releaseAccounts = accounts.release;
    const contracts = await deployAll();
    registry = contracts.reg;
    token = contracts.tok;
    tokenAddress = await token.getAddress();
  });

  after(async () => {
    await releaseAccounts?.();
  });

  it("invalidates a cached denial on first attestation", async () => {
    const rules = await ethers.getContractAt("ComplianceRules", complianceAddress, owner);
    await rules.checkCompliance(owner.address);
    expect(await rules.hasComplianceResult(owner.address)).to.equal(true);
    await attestUser(owner, 3, false);
    expect(await rules.hasComplianceResult(owner.address)).to.equal(false);
    expect(await rules.getComplianceResult(owner.address)).to.equal(ethers.ZeroHash);
  });

  it("should attest Alice, Bob, and a blacklisted Carol via permits", async () => {
    await attestUser(alice, 3, false);
    await attestUser(bob, 2, false);
    await attestUser(carol, 4, true);

    expect(await registry.isAttested(alice.address)).to.be.true;
    expect(await registry.isAttested(bob.address)).to.be.true;
    expect(await registry.isAttested(carol.address)).to.be.true;
  });

  it("should allow holders to grant compliance access", async () => {
    const tierFlags = ATTR.COMPLIANCE | ATTR.BLACKLIST;
    for (const holder of [alice, bob, carol]) {
      await (
        await registry
          .connect(holder)
          .grantAttributeAccess(complianceAddress, tierFlags, Purpose.TRANSFER_GATING)
      ).wait();
      expect(await registry.getGrantedAttributes(holder.address, complianceAddress)).to.equal(
        tierFlags,
      );
    }
  });

  it("should mint tokens to Alice", async () => {
    await (
      await token.connect(registrar).mint(ethers.id("Alice mint"), alice.address, 5n * TOKEN)
    ).wait();
    expect(await token.totalSupply()).to.equal(5n * TOKEN);
  });

  it("preserves a compliant holder's decrypted balance on self-transfer", async function () {
    if (!fhevm.isDevelopment) this.skip();
    const before = await balanceOf(alice);
    const supply = await token.totalSupply();
    await transfer(alice, alice, 1n * TOKEN);
    expect(await balanceOf(alice)).to.equal(before);
    expect(await token.totalSupply()).to.equal(supply);
  });

  it("preserves the decrypted balance when a spender transfers back to the owner", async function () {
    if (!fhevm.isDevelopment) this.skip();
    const before = await balanceOf(alice);
    const approval = await encryptTokenAmount(encryptor, {
      contractAddress: tokenAddress,
      userAddress: alice.address,
      amount: TOKEN,
    });
    await token.connect(alice).approveConfidential(bob.address, approval);
    const amount = await encryptTokenAmount(encryptor, {
      contractAddress: tokenAddress,
      userAddress: bob.address,
      amount: TOKEN,
    });
    await expect(token.connect(bob).transferFromConfidential(alice.address, alice.address, amount))
      .to.emit(token, "Transfer")
      .withArgs(alice.address, alice.address);
    expect(await balanceOf(alice)).to.equal(before);
  });

  it("should allow compliant transfer from Alice to Bob", async () => {
    await transfer(alice, bob, 2n * TOKEN);

    if (fhevm.isDevelopment) {
      expect(await balanceOf(alice)).to.equal(3n * TOKEN);
      expect(await balanceOf(bob)).to.equal(2n * TOKEN);
    }
  });

  it("should silently transfer nothing to a blacklisted recipient", async () => {
    await transfer(alice, carol, 1n * TOKEN);

    if (fhevm.isDevelopment) {
      expect(await balanceOf(alice)).to.equal(3n * TOKEN);
      expect(await balanceOf(carol)).to.equal(0n);
    }
  });

  it("should allow Alice to self-revoke", async () => {
    await (await registry.connect(alice).revokeIdentity()).wait();
    expect(await registry.isAttested(alice.address)).to.be.false;
  });

  it("should silently fail transfer after revocation (branch-free)", async () => {
    // ComplianceRules reports a revoked sender as non-compliant, so the
    // branch-free transfer moves 0 instead of reverting.
    await transfer(alice, bob, 1n * TOKEN);

    expect(await token.totalSupply()).to.equal(5n * TOKEN);
    if (fhevm.isDevelopment) {
      expect(await balanceOf(alice)).to.equal(3n * TOKEN);
      expect(await balanceOf(bob)).to.equal(2n * TOKEN);
    }
  });

  it("should restore transfers after Alice is attested again", async () => {
    await attestUser(alice, 3, false);
    await transfer(alice, bob, 1n * TOKEN);

    if (fhevm.isDevelopment) {
      expect(await balanceOf(alice)).to.equal(2n * TOKEN);
      expect(await balanceOf(bob)).to.equal(3n * TOKEN);
    }
  });
  it("preserves a blacklisted holder's decrypted balance on self-transfer", async function () {
    if (!fhevm.isDevelopment) this.skip();
    await token.connect(registrar).mint(ethers.id("Carol mint"), carol.address, TOKEN);
    const before = await balanceOf(carol);
    await transfer(carol, carol, 1n * TOKEN);
    expect(before).to.equal(TOKEN);
    expect(await balanceOf(carol)).to.equal(before);
  });
  it("preserves allowance when the sender has insufficient balance", async function () {
    if (!fhevm.isDevelopment) this.skip();
    expect(await delegatedTransfer(alice, bob, 3n * TOKEN, 4n * TOKEN)).to.equal(4n * TOKEN);
  });

  it("preserves allowance when the sender is blacklisted", async function () {
    if (!fhevm.isDevelopment) this.skip();
    expect(await delegatedTransfer(carol, bob, TOKEN, TOKEN)).to.equal(TOKEN);
  });

  it("preserves allowance when the recipient is blacklisted", async function () {
    if (!fhevm.isDevelopment) this.skip();
    expect(await delegatedTransfer(alice, carol, TOKEN, 2n * TOKEN)).to.equal(2n * TOKEN);
  });

  it("spends exactly the tokens moved by a successful delegated transfer", async function () {
    if (!fhevm.isDevelopment) this.skip();
    const previousSender = await balanceOf(alice);
    const previousRecipient = await balanceOf(bob);
    expect(await delegatedTransfer(alice, bob, TOKEN, 2n * TOKEN)).to.equal(TOKEN);
    expect(await balanceOf(alice)).to.equal(previousSender - TOKEN);
    expect(await balanceOf(bob)).to.equal(previousRecipient + TOKEN);
  });

  it("invalidates cached compliance when policy or attestation revision changes", async () => {
    const rules = await ethers.getContractAt("ComplianceRules", complianceAddress);
    const reader = rules.connect(alice);
    await reader.checkCompliance(alice.address);
    expect(await reader.hasComplianceResult(alice.address)).to.equal(true);
    expect(await reader.getComplianceResult(alice.address)).not.to.equal(ethers.ZeroHash);
    await rules.connect(owner).setMinComplianceLevel(4);
    expect(await reader.hasComplianceResult(alice.address)).to.equal(false);
    expect(await reader.getComplianceResult(alice.address)).to.equal(ethers.ZeroHash);
    await rules.connect(owner).setMinComplianceLevel(1);
    expect(await reader.hasComplianceResult(alice.address)).to.equal(false);
    await reader.checkCompliance(alice.address);
    expect(await reader.hasComplianceResult(alice.address)).to.equal(true);
    await registry.connect(alice).revokeIdentity();
    expect(await reader.hasComplianceResult(alice.address)).to.equal(false);
    expect(await reader.getComplianceResult(alice.address)).to.equal(ethers.ZeroHash);
    await reader.checkCompliance(alice.address);
    expect(await reader.hasComplianceResult(alice.address)).to.equal(true);
    await attestUser(alice, 3, false);
    expect(await reader.hasComplianceResult(alice.address)).to.equal(false);
    expect(await reader.getComplianceResult(alice.address)).to.equal(ethers.ZeroHash);
  });

  it("rejects a zero mint recipient without consuming the mint ID", async () => {
    const mintId = ethers.id("zero recipient");
    await expect(
      token.connect(registrar).mint(mintId, ethers.ZeroAddress, 1n),
    ).to.be.revertedWithCustomError(token, "InvalidMintRecipient");
    expect(await token.processedMints(mintId)).to.equal(ethers.ZeroHash);
  });
});
