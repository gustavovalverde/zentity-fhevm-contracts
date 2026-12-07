# @zentity/contracts

Smart contracts, ABIs, deployment manifests, and viem helpers for Zentity's on-chain compliance surfaces.

## Overview

This package contains two contract families:

- **Zama confidential contracts on Ethereum Sepolia**: `IdentityRegistry`, `ComplianceRules`, and `CompliantERC20` store encrypted identity attributes and evaluate encrypted compliance predicates.
- **Base mirror contracts on Base Sepolia**: `IdentityRegistryMirror` stores only public, level-aware compliance state for low-latency `isCompliant(address,uint8)` reads.

The mirror is intentionally plaintext and narrow. It stores no PII, proof hashes, FHE ciphertext handles, or commitments.
For the architecture boundary and production rationale, see [Production Attestation Architecture](docs/production-attestation-architecture.md#public-read-mirrors).

## Installation

```bash
npm install @zentity/contracts
```

## Quickstart

```ts
import {
  chainIdByNetwork,
  complianceLevels,
  getIdentityRegistryMirror,
  identityRegistryMirrorAbi,
} from "@zentity/contracts";
import { createPublicClient, http } from "viem";
import { baseSepolia } from "viem/chains";

const client = createPublicClient({
  chain: baseSepolia,
  transport: http("https://sepolia.base.org"),
});

const mirror = getIdentityRegistryMirror(client, {
  network: chainIdByNetwork.baseSepolia,
});

const compliant = await mirror.read.isCompliant([
  "0x0000000000000000000000000000000000000001",
  complianceLevels.basic,
]);
```

`compliant` is a `boolean`. `getIdentityRegistryMirror()` and `getIdentityRegistry()` return viem contracts typed by their ABIs, so `read`, `simulate`, and `write` only accept the contract's functions and arguments.

The ABIs are exported as const-typed arrays with lower-camel names, so viem and wagmi infer function names, arguments, and return types without casts:

```ts
import { identityRegistryMirrorAbi } from "@zentity/contracts";

const fullyCompliant = await client.readContract({
  address: mirror.address,
  abi: identityRegistryMirrorAbi,
  functionName: "isCompliant", // must name a view function in the ABI
  args: ["0x0000000000000000000000000000000000000001", complianceLevels.full],
}); // boolean
```

The same typed ABIs are available from `@zentity/contracts/abi`. The raw JSON ABIs stay available at `@zentity/contracts/abi/<ContractName>`, for example `@zentity/contracts/abi/IdentityRegistryMirror`; JSON imports are not const-typed.

## Attestation permits

`IdentityRegistry` stores two encrypted attributes for each wallet: the compliance level and the blacklist flag. A registrar authorizes each attestation, and the user's wallet submits it:

1. The registrar encrypts both attributes with the Zama SDK, for the registry address and the user's wallet, under one input proof.
2. The wallet signs its consent. The registrar signs an EIP-712 `AttestPermit` over the ciphertext handles and the digest of the exact consent arguments. The permit carries no attribute value.
3. The user's wallet calls `attestWithPermit` with the permit, the signed consent arguments, and the same encrypted attributes.

The registrar signs with the package helpers. Here, `consent` contains the wallet signature components, attribute mask, and consent deadline. The registrar's encryption supplies the two handles and their shared input proof.

```ts
import {
  ATTEST_PERMIT_TYPES,
  type AttestPermitData,
  getAttestConsentDigest,
  getAttestPermitDomain,
  getAttestPermitMessage,
} from "@zentity/contracts";
import { parseSignature } from "viem";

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
```

Submit the permit together with the original consent arguments and `encryptedAttributes`. When encoding the call with viem, pass the permit and consent deadlines as `bigint`.

## Networks

| Network | Chain ID | Contract family | Notes |
|---|---:|---|---|
| Hardhat | `31337` | Zama cleartext host contracts | Local development |
| Ethereum Sepolia | `11155111` | Zama confidential | Encrypted registry and compliance checks |
| Base Sepolia | `84532` | Mirror | Plaintext `IdentityRegistryMirror` |

## Development

Development uses Node.js 26 (see `.nvmrc`), Bun, and Hardhat 3 with Zama's `@fhevm/hardhat-plugin-v3`.

```bash
bun install
bun run compile
bun run test
bun run typecheck
```

To deploy to a local node and validate the deployment:

```bash
bunx hardhat node
bun run deploy:local
```

The node runs Zama's cleartext FHEVM host contracts, so encrypted values can be decrypted locally. `deploy:local` deploys the Ignition modules in `ignition/modules`, writes `deployments/localhost/addresses.json`, and runs the write-path validation.

## Deploy

### Ethereum Sepolia confidential contracts

Deploy a fresh IdentityRegistry proxy, ComplianceRules, and CompliantERC20. The
registry initializes its EIP-712 domain at version `3`. Set the intended owner
and registrar addresses before providing the owner's deployment key. The deploy
command checks that the key belongs to the expected owner before sending any
transaction. It grants the configured registrar permission, whether that address
is the owner or a separate account. The registrar is also the token’s initial
minter. The token owner can administer the minter role.

```bash
export CONFIDENTIAL_CHAIN_OWNER_ADDRESS=0x...
export CONFIDENTIAL_CHAIN_REGISTRAR_ADDRESS=0x...
export CONFIDENTIAL_CHAIN_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
CONFIDENTIAL_CHAIN_DEPLOYER_PRIVATE_KEY=0x... bun run deploy:sepolia
```

A retry resumes the `sepolia-consent-permits-v3` Ignition journal. Consolidation
and environment export require every future in that journal to succeed,
including the policy, token, and registrar authorization calls. Preserve the
journal with the release manifest.

Wait for the deployment transactions to finalize, then run read-only validation
with the same independently configured owner and registrar addresses. The
validator checks both roles, the recorded proxy implementation and executable
runtime, the permit typehash and domain, and the expected owner of each contract, and the registry, policy, and token
wiring, including the exact token minter.

```bash
bun run validate:sepolia
bun run print:deployments sepolia --env
```

### Base Sepolia mirror

Upgrade the existing proxy in place. Configure the expected owner and registrar
addresses independently. The upgrade verifies that the signer is the expected
proxy owner and that the registrar is authorized. It preserves the proxy,
registrar, and existing entries.

```bash
export BASE_SEPOLIA_OWNER_ADDRESS=0x...
export BASE_SEPOLIA_REGISTRAR_ADDRESS=0x...
export BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
BASE_SEPOLIA_PRIVATE_KEY=0x... bun run upgrade:base-sepolia
```

The `baseSepolia-mirror-generations-v1` Ignition journal records the upgrade.
Consolidation and environment export require the entire upgrade to succeed
before reporting the proxy and its new implementation. Preserve the journal
with the release manifest. If an interruption left the upgrade call initialized
before it requested a network interaction, the same command clears that call
through Ignition and resumes with the recorded implementation. An incomplete
call with a recorded interaction requires investigation before any state is
cleared.

After finality, validate read-only with the same expected addresses. The
validator checks both roles, the recorded implementation, and the generation
getter.

```bash
bun run validate:base-sepolia
```

Both validation commands run without a signing key. If the RPC variables are
unset, they use the public endpoints shown above.

After deployment, configure Zentity with:

```bash
BASE_SEPOLIA_IDENTITY_REGISTRY_MIRROR=0x...
BASE_SEPOLIA_RPC_URL=https://sepolia.base.org
BASE_SEPOLIA_REGISTRAR_PRIVATE_KEY=0x...
NEXT_PUBLIC_ENABLE_BASE_SEPOLIA=true
```

`BASE_SEPOLIA_REGISTRAR_PRIVATE_KEY` must correspond to the registrar address
configured for release validation. The deployed Base Sepolia manifest is shipped as
`@zentity/contracts/deployments/baseSepolia`, so application code should use the
package manifest by default and reserve env address overrides for alternate
deployments.

## Public Package Surface

The stable TypeScript surface is:

- `identityRegistryAbi`, `identityRegistryMirrorAbi`, `complianceRulesAbi`, `compliantErc20Abi` (const-typed)
- `deployments`, keyed by chain id
- `chainIdByNetwork`
- `getConfidentialContractAddresses()`
- `getIdentityRegistryMirrorAddress()`
- `getIdentityRegistry()`, `getIdentityRegistryMirror()`, returning `IdentityRegistryContract` and `IdentityRegistryMirrorContract`
- `attestedOnlyLevel`, `complianceLevels`
- `ATTEST_PERMIT_TYPES`, `getAttestPermitDomain()`, `getAttestPermitMessage()`, and the `AttestPermitData` type, for registrar permits
- `CONSENT_TYPES`, `getConsentRevision()`, `ATTR`, and `Purpose`, for user consent and attribute grants

Generated TypeChain sources and Hardhat deployment internals are not part of the public package API.

## License

MIT
