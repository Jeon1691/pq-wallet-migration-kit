# ERC-4337 v0.8: PQ migration on finalized-block forks

The fixture exercises the real [EntryPoint v0.8 deployment](https://github.com/eth-infinitism/account-abstraction/tree/v0.8.0)
at `0x4337084d9e255ff0702461cf8895ce9e3b5ff108` using
`getUserOpHash`, `getNonce`, and `handleOps`. It reads each fixed block hash
and EntryPoint runtime from the public RPC, then checks that the corresponding
disposable Anvil fork starts with exactly those bytes. No public broadcast is
attempted: the only public network requests are reads; all sends and funding
state changes go to loopback Anvil instances. The fork needs historical state
for the blocks listed below.

From the repository root with Node 26.5.0, Foundry 1.5.1, cached solc 0.8.30
and installed npm dev dependencies:

```sh
npm ci --ignore-scripts --no-audit --no-fund
bash examples/pq-evm/run.sh entrypoint-forks > entrypoint-report.json
```

Sources of the [fixture's off-chain-to-EVM verifier](../pq-evm/README.md)
are pinned by commit and SHA-256. No precompile is assumed. A local-only,
generated sponsor funds a synthetic account and its EntryPoint deposit.
Each fork includes a successful old ECDSA payment, an ECDSA-authorized
migration UserOp, and an ML-DSA-65 payment with a successful
`UserOperationEvent` plus observed balance and nonce changes. Migration
preserves the account address, deployed code and account balance; its
EntryPoint nonce advances and the deposit pays fees. ERC-1271 switches
from old ECDSA to ML-DSA-65. A newly signed old-key operation and a mutated
PQ operation are rejected with AA24; the already-mined PQ UserOp fails
again with AA25. Expected reverts are simulated using the same EntryPoint;
arbitrary RPC errors, out-of-gas and prefund errors are not accepted as
signature rejection. Positive paths are mined on the fork.

| Source chain | Finalized anchor block | Local handleOps gas (single PQ payment) |
| --- | ---: | ---: |
| Ethereum mainnet | 26,599,913 | 9,404,850 |
| Sepolia | 12,309,047 | 9,397,906 |
| Hoodi | 4,185,139 | 9,406,076 |

See the [observed run](report-2026-12-10.json) for block and runtime hashes.
Gas is illustrative for the pinned, unaudited full-computation verifier and
changes with signature/calldata and execution conditions. This is not a gas
or safety guarantee for a deployed wallet. It does not verify live broadcast,
public bundler admission or ERC-7562 rules, paymasters, aggregation, alternate
EntryPoint versions, or native Ethereum PQ support.
