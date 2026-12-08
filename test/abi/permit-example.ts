import type { Address, Hex, LocalAccount } from "viem";
import { parseSignature } from "viem";
import type { ConsentSignature, EncryptedIdentityAttributeHandles } from "../../src/index.js";
import {
  ATTEST_PERMIT_TYPES,
  type AttestPermitData,
  getAttestConsentDigest,
  getAttestPermitDomain,
  getAttestPermitMessage,
} from "../../src/index.js";

declare const consent: ConsentSignature;
declare const registrarAccount: LocalAccount;
declare const chainId: number;
declare const registryAddress: Address;
declare const user: Address;
declare const encryptedAttributes: EncryptedIdentityAttributeHandles;
declare const proofSetHash: Hex;
declare const policyVersion: number;
declare const nonce: bigint;
declare const deadline: number;

export async function buildExamplePermit() {
  // README example body
  const consentDigest = getAttestConsentDigest(consent);
  const signature = await registrarAccount.signTypedData({
    domain: getAttestPermitDomain(chainId, registryAddress),
    types: ATTEST_PERMIT_TYPES,
    primaryType: "AttestPermit",
    message: getAttestPermitMessage({
      user,
      encryptedAttributes,
      proofSetHash,
      consentDigest,
      policyVersion,
      nonce, // registry.read.nonces([user])
      deadline: BigInt(deadline),
    }),
  });
  const { r, s, v, yParity } = parseSignature(signature);
  const permit = {
    proofSetHash,
    consentDigest,
    policyVersion,
    deadline,
    v: Number(v ?? (yParity === 0 ? 27n : 28n)),
    r,
    s,
  } satisfies AttestPermitData;
  // End README example
  return permit;
}
