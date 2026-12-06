# Zentity FHEVM Architecture (Web3 Data Flow)

This document focuses on the Web3 data flow and where encryption happens in the
fhEVM flow. It is meant to be a high-level map for developers and reviewers.

## Web3 Data Flow (Encrypted State + Compliance)

```mermaid
flowchart TD
    Registrar["Registrar + Zama SDK"] -- "1a) Encrypt attributes for the user, sign permit over handles" --> AttIn["Ciphertext handles + proof + permit"]
    User["User Wallet + Zama SDK"] -- "1b) Encrypt transfer amount" --> EncIn["Ciphertext handle + proof"]
    AttIn -- "2) attestWithPermit from the user wallet" --> IR["IdentityRegistry"]
    EncIn -- "2) tx call" --> ERC["CompliantERC20"]

    subgraph OnChain["On-chain fhEVM"]
      IR -- "3) Stores encrypted attrs" --> IRState["Encrypted attributes: compliance level, blacklist flag"]
      IR -- "4) ACL grants" --> ACL["ACL per ciphertext handle"]
      ERC -- "5) calls" --> CR["ComplianceRules"]
      CR -- "6) queries" --> IR
      CR -- "7) returns ebool" --> ERC
      ERC -- "8) select transfer amount" --> ERCState["Encrypted balances"]
    end

    subgraph OffChain["Off-chain FHE coprocessor"]
      FHE["FHE Coprocessor"] <--> OnChain
    end

    User -- "9) grantAccessTo ComplianceRules" --> IR
    IR -- "10) AccessGranted event" --> UI["UI / dApp"]

    note1["Values are encrypted before they reach the chain and are stored as ciphertext handles with ACL permissions."]
    note2["ComplianceRules evaluates only for allowed callers; results are encrypted and ACL-protected."]

    note1 -.-> User
    note2 -.-> CR
```

### Key points
- **Encryption happens before submission** using the Zama SDK. The registrar
  encrypts identity attributes for the user's wallet and signs a permit over the
  ciphertext handles. The user's wallet encrypts token amounts. Inputs are
  submitted as `externalEuint*` handles with a proof.
- **No attribute value appears in a transaction.** The attestation permit binds
  the ciphertext handles, not the values they encrypt.
- **On-chain storage is always encrypted** (ciphertext handles), guarded by the
  ACL. No plaintext identity data is stored on-chain.
- **Ciphertexts remain polymorphically encrypted** under FHE operations, so
  computation happens without decryption and without changing confidentiality.
- **Compliance is evaluated under encryption** in `ComplianceRules`, and the
  encrypted boolean is consumed by `CompliantERC20` using `FHE.select`.
- **Access grants are explicit**: users must call `IdentityRegistry.grantAccessTo`
  for any contract to read or compute on their identity ciphertexts.
- **Silent failure**: if compliance or balance checks fail, the transfer silently
  becomes a zero transfer to avoid leaking sensitive conditions.

## How encryption is saved on-chain
- Encrypted values are stored as **ciphertext handles** in contract state.
- The ACL contract enforces who may use each handle for computation or decryption.
- `grantAccessTo` updates ACL rights for the user's ciphertext handles.

## Contracts involved
- `IdentityRegistry`: encrypted identity attributes + ACL grants.
- `ComplianceRules`: encrypted compliance checks (authorized or self-only).
- `CompliantERC20`: encrypted balances, compliance-gated transfers.

## Ownership and admin safety
- These contracts use **two-step ownership transfer**:
  1. `transferOwnership(newOwner)` by current owner
  2. `acceptOwnership()` by pending owner
- This reduces the risk of accidental loss of admin control.
- For production, transfer ownership to a multisig once deployments are verified.
