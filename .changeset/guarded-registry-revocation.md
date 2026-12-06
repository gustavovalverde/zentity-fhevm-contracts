---
"@zentity/contracts": minor
---

Registrars can call `IdentityRegistry.revokeIdentityForAttestation(user, expectedAttestationId)` to revoke a specific issuance. The call returns false and leaves the registry unchanged if the ID is zero, has already been revoked, or has been replaced. Read `currentAttestationId(user)` to obtain the ID of the current issuance before scheduling revocation.
