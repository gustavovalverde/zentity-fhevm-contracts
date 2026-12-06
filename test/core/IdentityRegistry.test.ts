/**
 * @title IdentityRegistry Tests
 * @notice Tests for the UUPS-upgradeable encrypted identity registry with
 *         ciphertext-bound EIP-712 permits, per-attribute grants, and the x402
 *         compliance surface
 */

import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/types";
import { expect } from "chai";
import { FunctionFragment, type ParamType } from "ethers";
import { network } from "hardhat";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  ATTEST_PERMIT_TYPES,
  ATTR,
  getAttestConsentDigest,
  getAttestPermitDomain,
  getAttestPermitMessage,
} from "../../src/index.js";
import type { IdentityRegistry } from "../../typechain-types/index.js";
import { attestIdentity, EMPTY_CONSENT_DIGEST, signAttestPermit } from "../utils/attestation.js";
import { encryptIdentityAttributes, type Handle } from "../utils/encrypted-inputs.js";

const { ethers, fhevm } = await network.create();

const CONSENT_TYPES = {
  UserConsent: [
    { name: "user", type: "address" },
    { name: "attributeMask", type: "uint8" },
    { name: "chainId", type: "uint256" },
    { name: "revision", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

/** Leaf `name:type` pairs of an ABI parameter list, with tuple components flattened. */
function abiLeaves(params: readonly ParamType[], prefix = ""): string[] {
  return params.flatMap((param) =>
    param.components
      ? abiLeaves(param.components, `${prefix}${param.name}.`)
      : [`${prefix}${param.name}:${param.type}`],
  );
}

describe("IdentityRegistry", () => {
  let registry: IdentityRegistry;
  let proxyAddress: string;
  let owner: HardhatEthersSigner;
  let registrar: HardhatEthersSigner;
  let user1: HardhatEthersSigner;
  let user2: HardhatEthersSigner;
  let verifier: HardhatEthersSigner;
  let others: HardhatEthersSigner[];
  let domain: ReturnType<typeof getAttestPermitDomain>;

  async function deployProxy() {
    const factory = await ethers.getContractFactory("IdentityRegistry");
    const impl = await factory.deploy();
    await impl.waitForDeployment();

    const proxyFactory = await ethers.getContractFactory("ERC1967Proxy");
    const initData = factory.interface.encodeFunctionData("initialize", [owner.address]);
    const proxy = await proxyFactory.deploy(await impl.getAddress(), initData);
    await proxy.waitForDeployment();

    return ethers.getContractAt("IdentityRegistry", await proxy.getAddress());
  }

  function attestUser(
    user: HardhatEthersSigner,
    complianceLevel: number,
    isBlacklisted: boolean,
    permitSigner: HardhatEthersSigner = registrar,
  ) {
    return attestIdentity(ethers, fhevm.client, {
      registry,
      registrar: permitSigner,
      user,
      complianceLevel,
      isBlacklisted,
    });
  }

  function encryptFor(user: HardhatEthersSigner, complianceLevel: number, isBlacklisted: boolean) {
    return encryptIdentityAttributes(fhevm.client, {
      contractAddress: proxyAddress,
      userAddress: user.address,
      complianceLevel,
      isBlacklisted,
    });
  }

  async function signConsent(
    signer: HardhatEthersSigner,
    attributeMask: number,
    revision: bigint,
    deadline?: number,
  ) {
    const chainId = (await ethers.provider.getNetwork()).chainId;
    const block = await ethers.provider.getBlock("latest");
    const dl = deadline ?? (block?.timestamp ?? 0) + 3600;

    const message = {
      user: signer.address,
      attributeMask,
      chainId,
      revision,
      deadline: dl,
    };

    const signature = await signer.signTypedData(domain, CONSENT_TYPES, message);
    const { v, r, s } = ethers.Signature.from(signature);

    return { v, r, s, attributeMask, deadline: dl };
  }

  async function decryptComplianceLevel(user: HardhatEthersSigner, reader = user) {
    const handle = await registry.connect(reader).getComplianceLevel(user.address);
    return fhevm.helpers.decryptUint8({
      euint8: handle as Handle,
      contractAddress: proxyAddress,
      userAddress: reader.address,
    });
  }

  async function decryptVerificationResult(reader: HardhatEthersSigner, key: string) {
    const result = await registry.connect(reader).getVerificationResult(key);
    return fhevm.helpers.decryptBool({
      ebool: result as Handle,
      contractAddress: proxyAddress,
      userAddress: reader.address,
    });
  }

  before(async () => {
    [owner, registrar, user1, user2, verifier, ...others] = await ethers.getSigners();
    registry = await deployProxy();
    proxyAddress = await registry.getAddress();

    await fhevm.assertCoprocessorInitialized(proxyAddress, "IdentityRegistry");

    const chainId = (await ethers.provider.getNetwork()).chainId;
    domain = getAttestPermitDomain(Number(chainId), proxyAddress);

    await registry.connect(owner).setRegistrar(registrar.address, true);

    // Authorize test signers as policy contracts for compliance check tests
    await registry.connect(owner).setAuthorizedPolicy(user1.address, true);
    await registry.connect(owner).setAuthorizedPolicy(user2.address, true);
    await registry.connect(owner).setAuthorizedPolicy(verifier.address, true);
  });

  describe("Initialization", () => {
    it("should set owner via proxy", async () => {
      expect(await registry.owner()).to.equal(owner.address);
    });

    it("should set owner as initial registrar", async () => {
      expect(await registry.registrars(owner.address)).to.be.true;
    });

    it("should prevent re-initialization", async () => {
      await expect(registry.initialize(user1.address)).to.revert(ethers);
    });

    it("should use the EIP-712 domain the package exports", async () => {
      const [, name, version, chainId, verifyingContract] = await registry.eip712Domain();
      expect({ name, version, chainId: Number(chainId), verifyingContract }).to.deep.equal(domain);
    });

    it("should hash the permit type the package exports", async () => {
      const encodedType = ethers.TypedDataEncoder.from({
        AttestPermit: [...ATTEST_PERMIT_TYPES.AttestPermit],
      }).encodeType("AttestPermit");
      expect(await registry.ATTEST_PERMIT_TYPEHASH()).to.equal(ethers.id(encodedType));
    });
  });

  describe("Registrar Management", () => {
    it("should allow owner to set registrar", async () => {
      await expect(registry.connect(owner).setRegistrar(registrar.address, true))
        .to.emit(registry, "RegistrarUpdated")
        .withArgs(registrar.address, true);

      expect(await registry.registrars(registrar.address)).to.be.true;
    });

    it("should revert when non-owner sets registrar", async () => {
      await expect(
        registry.connect(user1).setRegistrar(user2.address, true),
      ).to.be.revertedWithCustomError(registry, "OwnableUnauthorizedAccount");
    });

    it("should reject zero address registrar", async () => {
      await expect(
        registry.connect(owner).setRegistrar(ethers.ZeroAddress, true),
      ).to.be.revertedWithCustomError(registry, "ZeroAddress");
    });
  });

  describe("EIP-712 Permit Attestation", () => {
    it("should attest identity with valid permit", async () => {
      await attestUser(user1, 3, false);

      expect(await registry.isAttested(user1.address)).to.be.true;
      expect(await registry.attestationTimestamp(user1.address)).to.be.greaterThan(0);
      expect(await registry.currentAttestationId(user1.address)).to.equal(1n);
    });

    it("should emit IdentityAttested event", async () => {
      const { tx, permit, encryptedAttributes } = await attestUser(user2, 2, false);
      const permitHash = ethers.TypedDataEncoder.hash(
        getAttestPermitDomain(domain.chainId, proxyAddress),
        { AttestPermit: [...ATTEST_PERMIT_TYPES.AttestPermit] },
        getAttestPermitMessage({
          user: user2.address as `0x${string}`,
          encryptedAttributes,
          proofSetHash: permit.proofSetHash as `0x${string}`,
          consentDigest: permit.consentDigest,
          policyVersion: permit.policyVersion,
          nonce: 0n,
          deadline: BigInt(permit.deadline),
        }),
      );
      await expect(tx)
        .to.emit(registry, "IdentityAttested")
        .withArgs(user2.address, 2n, permitHash);
    });

    it("rejects a different valid consent from the one authorized by the permit", async () => {
      const holder = others[9];
      const encryptedAttributes = await encryptFor(holder, 3, false);
      const consent = await signConsent(holder, ATTR.ALL, 0n);
      const altered = await signConsent(holder, ATTR.COMPLIANCE, 0n);
      const consentDigest = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ["uint8", "bytes32", "bytes32", "uint8", "uint256"],
          [consent.v, consent.r, consent.s, consent.attributeMask, consent.deadline],
        ),
      );
      const input = {
        registry,
        registrar,
        userAddress: holder.address,
        encryptedAttributes,
        consentDigest: consentDigest as `0x${string}`,
      };
      const permit = await signAttestPermit(ethers, input);
      await expect(
        registry
          .connect(holder)
          .attestWithPermit(
            permit,
            altered.v,
            altered.r,
            altered.s,
            altered.attributeMask,
            altered.deadline,
            encryptedAttributes,
          ),
      ).to.be.revertedWithCustomError(registry, "InvalidPermitConsent");
      const modified = { ...permit, consentDigest: getAttestConsentDigest(altered) };
      await expect(
        registry
          .connect(holder)
          .attestWithPermit(
            modified,
            altered.v,
            altered.r,
            altered.s,
            altered.attributeMask,
            altered.deadline,
            encryptedAttributes,
          ),
      ).to.be.revertedWithCustomError(registry, "InvalidPermit");
      await expect(
        registry
          .connect(holder)
          .attestWithPermit(
            permit,
            consent.v,
            consent.r,
            consent.s,
            consent.attributeMask,
            consent.deadline,
            encryptedAttributes,
          ),
      ).to.emit(registry, "IdentityAttested");
    });

    it("should store proofSetHash from permit", async () => {
      expect(await registry.getProofSetHash(user1.address)).to.equal(ethers.ZeroHash);
    });

    it("should increment nonce after attestation", async () => {
      expect(await registry.nonces(user1.address)).to.equal(1n);
      expect(await registry.nonces(user2.address)).to.equal(1n);
    });

    it("should allow re-attestation and increment revision", async () => {
      const revBefore = await registry.revisions(user1.address);
      await attestUser(user1, 3, false);

      expect(await registry.revisions(user1.address)).to.equal(revBefore + 1n);
      expect(await registry.isAttested(user1.address)).to.be.true;
    });

    it("should revert on expired permit", async () => {
      const nonAttested = others[0];
      const block = await ethers.provider.getBlock("latest");
      const encryptedAttributes = await encryptFor(nonAttested, 3, false);
      const permit = await signAttestPermit(ethers, {
        registry,
        registrar,
        userAddress: nonAttested.address,
        encryptedAttributes,
        deadline: BigInt((block?.timestamp ?? 0) - 1),
      });

      await expect(
        registry
          .connect(nonAttested)
          .attestWithPermit(permit, 0, ethers.ZeroHash, ethers.ZeroHash, 0, 0, encryptedAttributes),
      ).to.be.revertedWithCustomError(registry, "PermitExpired");
    });

    it("should revert on non-registrar signer", async () => {
      await expect(attestUser(others[1], 3, false, user1)).to.be.revertedWithCustomError(
        registry,
        "InvalidPermit",
      );
    });

    it("should reject a permit submitted a second time", async () => {
      const replayer = others[2];
      const { permit, encryptedAttributes } = await attestUser(replayer, 3, false);

      await expect(
        registry
          .connect(replayer)
          .attestWithPermit(permit, 0, ethers.ZeroHash, ethers.ZeroHash, 0, 0, encryptedAttributes),
      ).to.be.revertedWithCustomError(registry, "InvalidPermit");
    });

    it("should invalidate a signed permit when identity is revoked before submission", async () => {
      const revokable = others[3];
      await attestUser(revokable, 3, false);

      const encryptedAttributes = await encryptFor(revokable, 4, false);
      const permit = await signAttestPermit(ethers, {
        registry,
        registrar,
        userAddress: revokable.address,
        encryptedAttributes,
      });

      await registry.connect(registrar).revokeIdentityFor(revokable.address);

      await expect(
        registry
          .connect(revokable)
          .attestWithPermit(permit, 0, ethers.ZeroHash, ethers.ZeroHash, 0, 0, encryptedAttributes),
      ).to.be.revertedWithCustomError(registry, "InvalidPermit");

      expect(await registry.nonces(revokable.address)).to.equal(2n);
    });

    it("should accept consent signed for the target revision on re-attestation", async () => {
      const consentUser = others[4];
      await attestUser(consentUser, 3, false);

      const currentRevision = await registry.revisions(consentUser.address);
      const targetRevision = currentRevision + 1n;
      const encryptedAttributes = await encryptFor(consentUser, 4, false);
      const consent = await signConsent(consentUser, ATTR.ALL, targetRevision);
      const permit = await signAttestPermit(ethers, {
        registry,
        registrar,
        userAddress: consentUser.address,
        encryptedAttributes,
        consentDigest: getAttestConsentDigest(consent),
      });

      await registry
        .connect(consentUser)
        .attestWithPermit(
          permit,
          consent.v,
          consent.r,
          consent.s,
          consent.attributeMask,
          consent.deadline,
          encryptedAttributes,
        );

      expect(await registry.revisions(consentUser.address)).to.equal(targetRevision);
      expect(await registry.nonces(consentUser.address)).to.equal(2n);
    });
  });

  describe("Permit binds the ciphertexts", () => {
    let holder: HardhatEthersSigner;

    before(() => {
      holder = others[5];
    });

    async function permitFor(
      encryptedAttributes: Awaited<ReturnType<typeof encryptFor>>,
      userAddress = holder.address,
    ) {
      return signAttestPermit(ethers, { registry, registrar, userAddress, encryptedAttributes });
    }

    it("rejects a permit for one set of ciphertexts submitted with another", async () => {
      const approved = await encryptFor(holder, 1, false);
      const substituted = await encryptFor(holder, 4, false);
      const permit = await permitFor(approved);

      await expect(
        registry
          .connect(holder)
          .attestWithPermit(permit, 0, ethers.ZeroHash, ethers.ZeroHash, 0, 0, substituted),
      ).to.be.revertedWithCustomError(registry, "InvalidPermit");
    });

    it("rejects signed handles submitted without an input proof", async () => {
      const approved = await encryptFor(holder, 3, false);
      const permit = await permitFor(approved);

      await expect(
        registry
          .connect(holder)
          .attestWithPermit(permit, 0, ethers.ZeroHash, ethers.ZeroHash, 0, 0, {
            ...approved,
            inputProof: "0x",
          }),
      ).to.be.revertedWithCustomError(registry, "MissingInputProof");
    });

    it("rejects a permit when one ciphertext handle is replaced", async () => {
      const approved = await encryptFor(holder, 3, true);
      const other = await encryptFor(holder, 3, false);
      const permit = await permitFor(approved);

      await expect(
        registry
          .connect(holder)
          .attestWithPermit(permit, 0, ethers.ZeroHash, ethers.ZeroHash, 0, 0, {
            ...approved,
            isBlacklisted: other.isBlacklisted,
          }),
      ).to.be.revertedWithCustomError(registry, "InvalidPermit");
    });

    it("rejects a permit when the signed metadata is altered", async () => {
      const approved = await encryptFor(holder, 3, false);
      const permit = await permitFor(approved);

      for (const altered of [
        { ...permit, proofSetHash: ethers.id("other proof set") },
        { ...permit, policyVersion: permit.policyVersion + 1 },
      ]) {
        await expect(
          registry
            .connect(holder)
            .attestWithPermit(altered, 0, ethers.ZeroHash, ethers.ZeroHash, 0, 0, approved),
        ).to.be.revertedWithCustomError(registry, "InvalidPermit");
      }
    });

    it("rejects a permit and its ciphertexts submitted by another wallet", async () => {
      const approved = await encryptFor(holder, 3, false);
      const permit = await permitFor(approved);
      const thief = others[6];

      await expect(
        registry
          .connect(thief)
          .attestWithPermit(permit, 0, ethers.ZeroHash, ethers.ZeroHash, 0, 0, approved),
      ).to.be.revertedWithCustomError(registry, "InvalidPermit");
    });

    it("rejects signed handles whose input proof was made for another user", async () => {
      // The registrar signs handles encrypted for the wrong wallet. The permit
      // matches, but the coprocessors signed the handles for that other wallet.
      const misdirected = await encryptFor(others[6], 3, false);
      const permit = await permitFor(misdirected);
      const inputVerifier = {
        interface: new ethers.Interface(["error InvalidSigner(address signerRecovered)"]),
      };

      await expect(
        registry
          .connect(holder)
          .attestWithPermit(permit, 0, ethers.ZeroHash, ethers.ZeroHash, 0, 0, misdirected),
      ).to.be.revertedWithCustomError(inputVerifier, "InvalidSigner");
      expect(await registry.isAttested(holder.address)).to.be.false;
    });

    it("accepts a permit a viem registrar signs with the package helpers", async () => {
      const viemRegistrar = privateKeyToAccount(generatePrivateKey());
      await registry.connect(owner).setRegistrar(viemRegistrar.address, true);
      const viemHolder = others[10];
      const encryptedAttributes = await encryptFor(viemHolder, 3, false);
      const latest = await ethers.provider.getBlock("latest");
      const deadline = BigInt((latest?.timestamp ?? 0) + 3600);
      const proofSetHash = ethers.id("proof set") as `0x${string}`;

      const signature = await viemRegistrar.signTypedData({
        domain: getAttestPermitDomain(domain.chainId, proxyAddress),
        types: ATTEST_PERMIT_TYPES,
        primaryType: "AttestPermit",
        message: getAttestPermitMessage({
          user: viemHolder.address as `0x${string}`,
          encryptedAttributes,
          proofSetHash,
          consentDigest: EMPTY_CONSENT_DIGEST,
          policyVersion: 2,
          nonce: await registry.nonces(viemHolder.address),
          deadline,
        }),
      });
      const { v, r, s } = ethers.Signature.from(signature);

      await registry
        .connect(viemHolder)
        .attestWithPermit(
          {
            proofSetHash,
            consentDigest: EMPTY_CONSENT_DIGEST,
            policyVersion: 2,
            deadline,
            v,
            r,
            s,
          },
          0,
          ethers.ZeroHash,
          ethers.ZeroHash,
          0,
          0,
          encryptedAttributes,
        );
      expect(await registry.getProofSetHash(viemHolder.address)).to.equal(proofSetHash);
      expect(await registry.getPolicyVersion(viemHolder.address)).to.equal(2n);
    });

    it("stores exactly the ciphertexts the permit authorized", async () => {
      const approved = await encryptFor(holder, 2, true);
      const permit = await permitFor(approved);

      await registry
        .connect(holder)
        .attestWithPermit(permit, 0, ethers.ZeroHash, ethers.ZeroHash, 0, 0, approved);

      expect(await registry.connect(holder).getComplianceLevel(holder.address)).to.equal(
        approved.complianceLevel,
      );
      expect(await registry.connect(holder).getBlacklistStatus(holder.address)).to.equal(
        approved.isBlacklisted,
      );
      expect(await decryptComplianceLevel(holder)).to.equal(2);
    });
  });

  describe("No cleartext attributes on chain", () => {
    const removedAttribute = /birth|country|nationality|\bdob\b|\bage\b/i;

    it("accepts only ciphertext handles and permit metadata in attestWithPermit", () => {
      const fragment = registry.interface.getFunction("attestWithPermit");
      expect(abiLeaves(fragment.inputs)).to.deep.equal([
        "permit.proofSetHash:bytes32",
        "permit.consentDigest:bytes32",
        "permit.policyVersion:uint32",
        "permit.deadline:uint256",
        "permit.v:uint8",
        "permit.r:bytes32",
        "permit.s:bytes32",
        "consentV:uint8",
        "consentR:bytes32",
        "consentS:bytes32",
        "consentAttributeMask:uint8",
        "consentDeadline:uint256",
        "encryptedAttributes.complianceLevel:bytes32",
        "encryptedAttributes.isBlacklisted:bytes32",
        "encryptedAttributes.inputProof:bytes",
      ]);
    });

    it("has no function, event, or parameter for a removed attribute", () => {
      const names = registry.interface.fragments.flatMap((fragment) => [
        "name" in fragment ? String(fragment.name) : "",
        ...abiLeaves(fragment.inputs),
        ...(FunctionFragment.isFragment(fragment) ? abiLeaves(fragment.outputs) : []),
      ]);
      expect(names.filter((name) => removedAttribute.test(name))).to.deep.equal([]);
    });

    it("emits only metadata in registry events", () => {
      const eventParameters = new Set(
        registry.interface.fragments
          .filter((fragment) => fragment.type === "event")
          .flatMap((fragment) => abiLeaves(fragment.inputs)),
      );
      expect([...eventParameters].sort()).to.deep.equal(
        [
          "user:address",
          "attestationId:uint256",
          "permitHash:bytes32",
          "grantee:address",
          "attributeMask:uint8",
          "purpose:uint8",
          "registrar:address",
          "status:bool",
          "policy:address",
          "previousOwner:address",
          "newOwner:address",
          "version:uint64",
          "implementation:address",
        ].sort(),
      );
    });

    it("sends calldata and events that a registrar builds without the attribute values", async () => {
      const subject = others[7];
      const { tx, permit, encryptedAttributes } = await attestUser(subject, 4, true);
      const receipt = await tx.wait();

      // The calldata is fully determined by the permit and the encrypted inputs,
      // none of which carries a cleartext attribute. Only the protocol input proof
      // carries more: on this local cleartext stack it embeds the values so the
      // node can decrypt them, while a production proof holds only the handles
      // and the coprocessor signatures.
      const expected = registry.interface.encodeFunctionData("attestWithPermit", [
        permit,
        0,
        ethers.ZeroHash,
        ethers.ZeroHash,
        0,
        0,
        encryptedAttributes,
      ]);
      expect(tx.data).to.equal(expected);

      const registryLogs = (receipt?.logs ?? []).filter(
        (log) => log.address.toLowerCase() === proxyAddress.toLowerCase(),
      );
      expect(registryLogs).to.have.length(1);
      expect(registry.interface.parseLog(registryLogs[0])?.name).to.equal("IdentityAttested");
      expect(registryLogs[0].topics).to.deep.equal([
        registry.interface.getEvent("IdentityAttested").topicHash,
        ethers.zeroPadValue(subject.address, 32).toLowerCase(),
        ethers.toBeHex(await registry.currentAttestationId(subject.address), 32),
        registry.interface.parseLog(registryLogs[0])?.args.permitHash,
      ]);
      expect(registryLogs[0].data).to.equal("0x");

      expect(await decryptComplianceLevel(subject)).to.equal(4);
    });
  });

  describe("Encrypted Data Retrieval", () => {
    it("should allow user to read their compliance level", async () => {
      expect(await decryptComplianceLevel(user1)).to.equal(3);
    });

    it("should allow user to read their blacklist status", async () => {
      const encryptedBlacklist = await registry.connect(user1).getBlacklistStatus(user1.address);
      const isBlacklisted = await fhevm.helpers.decryptBool({
        ebool: encryptedBlacklist as Handle,
        contractAddress: proxyAddress,
        userAddress: user1.address,
      });
      expect(isBlacklisted).to.be.false;
    });

    it("should revert for non-attested users", async () => {
      const unattested = others[8];
      await expect(
        registry.connect(unattested).getComplianceLevel(unattested.address),
      ).to.be.revertedWithCustomError(registry, "NotAttested");
    });
  });

  describe("Per-Attribute Grants", () => {
    it("should block verifier before grant", async () => {
      await expect(
        registry.connect(verifier).getComplianceLevel(user1.address),
      ).to.be.revertedWithCustomError(registry, "AccessProhibited");
    });

    it("should grant only the compliance attribute with purpose", async () => {
      await expect(
        registry
          .connect(user1)
          .grantAttributeAccess(verifier.address, ATTR.COMPLIANCE, 1), // TRANSFER_GATING
      )
        .to.emit(registry, "AttributeAccessGranted")
        .withArgs(user1.address, verifier.address, ATTR.COMPLIANCE, 1);

      expect(await registry.getGrantedAttributes(user1.address, verifier.address)).to.equal(
        ATTR.COMPLIANCE,
      );
    });

    it("should allow verifier to read granted attribute", async () => {
      expect(await decryptComplianceLevel(user1, verifier)).to.equal(3);
    });

    it("should block verifier from reading ungranted attribute", async () => {
      await expect(
        registry.connect(verifier).getBlacklistStatus(user1.address),
      ).to.be.revertedWithCustomError(registry, "AccessProhibited");
    });

    it("should reject attribute bits outside ATTR_ALL", async () => {
      for (const mask of [0x01, 0x02, 0x10, 0x0f]) {
        await expect(registry.connect(user1).grantAttributeAccess(verifier.address, mask, 0))
          .to.be.revertedWithCustomError(registry, "InvalidAttributeMask")
          .withArgs(mask);
      }
    });

    it("should grant all attributes via grantAccessTo", async () => {
      const other = others[3];
      await expect(registry.connect(user1).grantAccessTo(other.address))
        .to.emit(registry, "AttributeAccessGranted")
        .withArgs(user1.address, other.address, ATTR.ALL, 0); // Purpose.COMPLIANCE_CHECK

      expect(await registry.getGrantedAttributes(user1.address, other.address)).to.equal(ATTR.ALL);
    });

    it("should reject zero address grantee", async () => {
      await expect(
        registry.connect(user1).grantAttributeAccess(ethers.ZeroAddress, ATTR.ALL, 0),
      ).to.be.revertedWithCustomError(registry, "ZeroAddress");
    });
  });

  describe("Compliance Checks (x402 Surface)", () => {
    function resultKey(types: string[], values: unknown[]) {
      return ethers.keccak256(ethers.solidityPacked(types, values));
    }

    it("should pass compliance check when level meets requirement", async () => {
      await registry.connect(user1).checkCompliance(user1.address, 2);
      const revision = await registry.revisions(user1.address);
      const key = resultKey(
        ["address", "string", "uint8", "uint256"],
        [user1.address, "compliance", 2, revision],
      );
      expect(await decryptVerificationResult(user1, key)).to.be.true;
    });

    it("should fail compliance check when level is insufficient", async () => {
      await registry.connect(user1).checkCompliance(user1.address, 5);
      const revision = await registry.revisions(user1.address);
      const key = resultKey(
        ["address", "string", "uint8", "uint256"],
        [user1.address, "compliance", 5, revision],
      );
      expect(await decryptVerificationResult(user1, key)).to.be.false;
    });

    it("should fail compliance check for a blacklisted user at a sufficient level", async () => {
      const blacklisted = others[9];
      await attestUser(blacklisted, 4, true);
      await registry.connect(owner).setAuthorizedPolicy(blacklisted.address, true);

      await registry.connect(blacklisted).checkCompliance(blacklisted.address, 1);
      const revision = await registry.revisions(blacklisted.address);
      const key = resultKey(
        ["address", "string", "uint8", "uint256"],
        [blacklisted.address, "compliance", 1, revision],
      );
      expect(await decryptVerificationResult(blacklisted, key)).to.be.false;
    });

    it("should check hasMinComplianceLevel individually", async () => {
      await registry.connect(user1).hasMinComplianceLevel(user1.address, 3);
      const revision = await registry.revisions(user1.address);
      const key = resultKey(
        ["address", "string", "uint8", "uint256"],
        [user1.address, "minLevel", 3, revision],
      );
      expect(await decryptVerificationResult(user1, key)).to.be.true;
    });

    it("should check isNotBlacklisted", async () => {
      await registry.connect(user1).isNotBlacklisted(user1.address);
      const revision = await registry.revisions(user1.address);
      const key = resultKey(
        ["address", "string", "uint256"],
        [user1.address, "notBlacklisted", revision],
      );
      expect(await decryptVerificationResult(user1, key)).to.be.true;
    });
  });

  describe("Bidirectional Revocation", () => {
    it("should allow user to self-revoke", async () => {
      expect(await registry.isAttested(user2.address)).to.be.true;

      await expect(registry.connect(user2).revokeIdentity())
        .to.emit(registry, "IdentityRevoked")
        .withArgs(user2.address);

      expect(await registry.isAttested(user2.address)).to.be.false;
      expect(await registry.attestationTimestamp(user2.address)).to.equal(0n);
      expect(await registry.getProofSetHash(user2.address)).to.equal(ethers.ZeroHash);
    });

    it("should allow registrar to revoke", async () => {
      await attestUser(user2, 2, false);
      expect(await registry.isAttested(user2.address)).to.be.true;

      await expect(registry.connect(registrar).revokeIdentityFor(user2.address))
        .to.emit(registry, "IdentityRevoked")
        .withArgs(user2.address);

      expect(await registry.isAttested(user2.address)).to.be.false;
    });

    it("guards registrar revocation against replacement and duplicate delivery", async () => {
      const user = others[9];
      const guardedRegistry = registry.connect(registrar);
      await attestUser(user, 2, false);
      const oldId = await registry.currentAttestationId(user.address);
      await attestUser(user, 3, false);
      const currentId = await registry.currentAttestationId(user.address);
      const nonce = await registry.nonces(user.address);
      const revision = await registry.revisions(user.address);

      await expect(
        registry.connect(user).revokeIdentityForAttestation(user.address, currentId),
      ).to.be.revertedWithCustomError(registry, "OnlyRegistrar");
      expect(await guardedRegistry.revokeIdentityForAttestation.staticCall(user.address, 0n)).to.be
        .false;
      expect(await guardedRegistry.revokeIdentityForAttestation.staticCall(user.address, oldId)).to
        .be.false;
      await expect(guardedRegistry.revokeIdentityForAttestation(user.address, oldId)).not.to.emit(
        registry,
        "IdentityRevoked",
      );
      expect(await registry.currentAttestationId(user.address)).to.equal(currentId);
      expect(await registry.nonces(user.address)).to.equal(nonce);
      expect(await registry.revisions(user.address)).to.equal(revision);

      expect(await guardedRegistry.revokeIdentityForAttestation.staticCall(user.address, currentId))
        .to.be.true;
      await expect(guardedRegistry.revokeIdentityForAttestation(user.address, currentId))
        .to.emit(registry, "IdentityRevoked")
        .withArgs(user.address);
      expect(await registry.currentAttestationId(user.address)).to.equal(0n);
      expect(await guardedRegistry.revokeIdentityForAttestation.staticCall(user.address, currentId))
        .to.be.false;
    });

    it("should close every read and predicate after revocation", async () => {
      await expect(
        registry.connect(user2).getComplianceLevel(user2.address),
      ).to.be.revertedWithCustomError(registry, "NotAttested");
      await expect(
        registry.connect(user2).getBlacklistStatus(user2.address),
      ).to.be.revertedWithCustomError(registry, "NotAttested");
      await expect(
        registry.connect(user2).checkCompliance(user2.address, 1),
      ).to.be.revertedWithCustomError(registry, "NotAttested");
    });

    it("should revert when non-registrar calls revokeIdentityFor", async () => {
      await expect(
        registry.connect(user1).revokeIdentityFor(user1.address),
      ).to.be.revertedWithCustomError(registry, "OnlyRegistrar");
    });

    it("should revert when revoking non-attested user", async () => {
      const unattested = others[8];
      await expect(registry.connect(unattested).revokeIdentity()).to.be.revertedWithCustomError(
        registry,
        "NotAttested",
      );
    });

    it("should re-attest with fresh ciphertexts and no carried-over grants", async () => {
      await attestUser(user2, 2, false);
      await registry.connect(user2).grantAttributeAccess(verifier.address, ATTR.COMPLIANCE, 0);
      expect(await decryptComplianceLevel(user2, verifier)).to.equal(2);
      await registry.connect(user2).revokeIdentity();

      await attestUser(user2, 1, false);
      expect(await registry.isAttested(user2.address)).to.be.true;
      expect(await registry.getGrantedAttributes(user2.address, verifier.address)).to.equal(0);
      await expect(
        registry.connect(verifier).getComplianceLevel(user2.address),
      ).to.be.revertedWithCustomError(registry, "AccessProhibited");

      await registry.connect(user2).checkCompliance(user2.address, 2);
      const revision = await registry.revisions(user2.address);
      const key = ethers.keccak256(
        ethers.solidityPacked(
          ["address", "string", "uint8", "uint256"],
          [user2.address, "compliance", 2, revision],
        ),
      );
      expect(await decryptVerificationResult(user2, key)).to.be.false;
    });
  });

  describe("Constants", () => {
    it("should expose the attribute constants the package exports", async () => {
      expect(await registry.ATTR_COMPLIANCE()).to.equal(ATTR.COMPLIANCE);
      expect(await registry.ATTR_BLACKLIST()).to.equal(ATTR.BLACKLIST);
      expect(await registry.ATTR_ALL()).to.equal(ATTR.ALL);
    });
  });
});
