---
"@zentity/contracts": minor
---

Registrars can read `IdentityRegistryMirror.currentComplianceGeneration(user)` and pass the result to `revokeAttestationForGeneration(user, expectedGeneration)`. A newer compliance write makes that revocation a no-op, even when it records the same level.
