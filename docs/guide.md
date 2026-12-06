# Guide (deployment, testing, funding, ownership)

## Environment files

Common Node conventions are supported:

- `.env` — shared defaults (non-secrets)
- `.env.local` — secrets or machine-specific values
- Optional: `.env.<env>` / `.env.<env>.local` when `NODE_ENV` is set

Use `.env.example` as the template.

## Local deploy (hardhat node)

1) Start a local node. The FHEVM plugin deploys Zama's cleartext host contracts on
   it before it accepts requests:

```bash
bunx hardhat node
```

2) Deploy to localhost:

```bash
bun run deploy:local
```

The local deploy command also runs write-path validation against the deployed
`IdentityRegistryMirror`: record, threshold read, level update, and revoke.
To rerun validation without redeploying:

```bash
bun run validate:local
```

3) Print addresses:

```bash
bun run print:deployments localhost --env
```

Ignition records the deployment in `ignition/deployments/chain-31337`, which a
restarted node invalidates, and `bun run consolidate localhost` writes the
addresses to `deployments/localhost/addresses.json`. Both stay out of Git.
`deployments/hardhat/addresses.json`, the published local manifest, holds the
addresses a fresh node gets from `bun run deploy:local`.

## Testnet releases

Follow the [README release commands](../README.md#deploy) for Sepolia deployment
and the Base Sepolia mirror upgrade. The README lists the required owner and
registrar addresses and the commands for read-only validation and printing the
release addresses.

The Base mirror is the public read layer for x402 and other resource servers.
For the rationale and privacy boundary, see
[Production Attestation Architecture](production-attestation-architecture.md#public-read-mirrors).

## Testing

### Step-up matrix

Run these in order as you get closer to production deployments.

1) Lint + types:

```bash
bun run lint
bun run lint:sol
bun run typecheck
```

2) In-process Hardhat tests (fast, no node):

```bash
bun run test
```

3) Local network tests:

```bash
# terminal 1
bunx hardhat node

# terminal 2
bun run test:local
```

4) Deployed contracts on Sepolia (read-only, no key needed):

```bash
bun run validate:sepolia
```

5) Sepolia integration test (sends transactions):

```bash
CONFIDENTIAL_CHAIN_DEPLOYER_PRIVATE_KEY=0x... bun run test:sepolia
```

It deploys a fresh registry, rules contract, and token, then runs the full
attest, grant, mint, and transfer flow through the Zama testnet relayer.
`@fhevm/hardhat-plugin-v3` encrypts only on development networks
([plugin note](https://github.com/zama-ai/fhevm-mocks/blob/release/0.13.x/hardhat/v3/fhevm-hardhat-template/pkg/README.md)),
so on Sepolia the test encrypts with an `@fhevm/sdk` client instead. The
deployer funds three temporary accounts for the run and gets their remaining
balance back at the end.

## Sepolia faucets

Faucet requirements can change over time. If one faucet rejects your wallet,
try another.

- https://sepoliafaucet.org (public, no registration)
- https://cloud.google.com/application/web3/faucet/ethereum/sepolia (Google account login)
- https://www.alchemy.com/faucets/ethereum-sepolia (eligibility checks may include mainnet ETH balance and activity)
- https://faucet.quicknode.com/ethereum/sepolia (requires mainnet ETH balance)
- https://www.infura.io/faucet/sepolia (account login)

Suggested flow:
1) Create a dedicated testnet deployer wallet.
2) Request Sepolia ETH from a faucet.
3) Confirm funds in a Sepolia explorer.
4) Deploy contracts.

## Ownership & admin safety

All admin-managed contracts in this repo use **two-step ownership transfer**:

1) `transferOwnership(newOwner)` by the current owner
2) `acceptOwnership()` by the pending owner

This prevents accidental ownership loss and makes transfers explicit.

Best practices:
- Use a **dedicated deployer wallet** (testnet only).
- Move ownership to a **multisig** after deployment.
- Avoid renouncing ownership unless no admin actions are ever needed.
- Keep the mirror registrar key separate from the proxy owner. The registrar
  writes mirrored compliance; ownership controls upgrades and registrar
  rotation.
- Revocation emits both `IdentityRevoked(user)` and `LevelUpdated(user, level, 0)`.
  Lifecycle indexers can subscribe to revocations; level-only indexers can
  remain consistent from level events alone.
- `currentMirrorAttestationId` is a mirror-local marker. It is stable across level
  changes and distinct from the encrypted fhEVM registry revision.
- `MAX_COMPLIANCE_LEVEL` is intentionally fixed at `4` for the current Zentity
  tier scale. Expanding the scale requires a proxy upgrade and a runbook entry.
- Before any mainnet deployment, add an operational circuit breaker or registrar
  pause path so a compromised registrar key can be contained quickly.
