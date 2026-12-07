---
"@zentity/contracts": minor
---

`IdentityRegistry` attestations no longer put identity attributes on-chain in cleartext. The registrar's `AttestPermit` now signs the ciphertext handles that the user submits instead of the attribute values, so neither the permit nor the transaction carries a value, and a permit authorizes only the exact ciphertexts it was signed for. Breaking.

The registry now stores only the encrypted compliance level and blacklist flag. Birth year offset and country code are removed:

- `AttestPermitData` holds `proofSetHash`, `consentDigest`, `policyVersion`, `deadline`, `v`, `r`, and `s`. `EncryptedIdentityAttributes` holds `complianceLevel`, `isBlacklisted`, and `inputProof`.
- The EIP-712 domain version is `"3"`. The permit type is `AttestPermit(address user,bytes32 complianceLevelHandle,bytes32 isBlacklistedHandle,bytes32 proofSetHash,bytes32 consentDigest,uint32 policyVersion,uint256 nonce,uint256 deadline)`, which `ATTEST_PERMIT_TYPES` and `getAttestPermitDomain()` match. The new `getAttestPermitMessage()` builds the message from the encrypted attributes. `getAttestPermitDomain()` returns a checksummed address and throws for an invalid one.
- The permit covers the consent digest. The registry checks the digest of the submitted consent fields before accepting the permit. `IdentityAttested` emits the wallet, attestation ID, and permit hash.
- `isFromCountry`, `getBirthYearOffset`, `getCountryCode`, `ATTR_BIRTH_YEAR`, `ATTR_COUNTRY`, and `ComplianceRules.checkComplianceWithCountry` are removed.
- `ATTR_ALL` and `ATTR.ALL` are `0x0C`. `grantAttributeAccess` reverts with `InvalidAttributeMask` when the mask sets any other bit, including the former birth-year (`0x01`) and country (`0x02`) bits.
- `Purpose` drops `AGE_VERIFICATION` and `NATIONALITY_CHECK`, so `TRANSFER_GATING` is now `1` and `AUDIT` is now `2`.

Registrars must encrypt the two attributes themselves, for the registry and the user's wallet, sign the permit over the returned handles, and give the user the encrypted attributes with the permit. User consent signatures use the version `"3"` domain.

Deploy a new `IdentityRegistry` proxy rather than upgrading an existing one. A proxy upgraded in place keeps domain version `"2"` and rejects the new permits. Identities attested on earlier deployments must be attested again.

`CompliantERC20` takes an explicit initial minter address. The owner administers the minter role, and only the configured minter can mint. Sepolia deployment configures the app registrar as the token minter.

Token transfers to the sending account preserve its balance. Token minting requires a nonzero `bytes32 mintId`. Each ID can be processed once, and `Minted(mintId, to, amount)` identifies the successful operation. `processedMints(mintId)` returns the ABI-encoded recipient and amount commitment, or zero when there is no processed mint.
