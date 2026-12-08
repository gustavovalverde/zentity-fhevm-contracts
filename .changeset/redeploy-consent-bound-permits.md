---
"@zentity/contracts": minor
---

The Sepolia and Base Sepolia deployment manifests point at the redeployed contracts. On Sepolia, `IdentityRegistry` is `0x454492bd6Dfa5B5936bcf92aDFC6B711395EC677`, `ComplianceRules` is `0x9962be61b158B67A4bb500D5A132A964ed0aFDa5`, and `CompliantERC20` is `0x9dc0C888D93aCe7F9D446125C8dDFcE8647Da3f8`. On Base Sepolia, the `IdentityRegistryMirror` proxy keeps its address, `0x0CF34291E5Ba44dA4a86927260DEED0cAb80eC16`, and now runs implementation `0xdFd6Ad68DEE5d1988FfA606ca893474951e385d5`.

Identities attested on the previous Sepolia registry must be attested again.
