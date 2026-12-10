# Local EVM: ECDSA → ML-DSA-65 on the same smart account

This development-only fixture uses the pinned, unaudited
[SKALE ML-DSA Solidity library](https://github.com/skalenetwork/mldsa-solidity/tree/088fee22dcacfc788fbf79bcc1b62daf4f26a5cf)
with a fixed context and a real EVM verification call. There is no mocked
precompile or Node-side signature oracle: Node generates signatures and
independently checks them; the EVM contract makes its own decision.

From the repository root, use Node 26.5.0 and Foundry 1.5.1 with a cached
solc 0.8.30 (CI provisions it via the reference build):

```sh
npm ci --ignore-scripts --no-audit --no-fund
bash examples/pq-evm/run.sh > pq-evm-report.json
```

The runner fetches exactly three pinned upstream source files and verifies
their SHA-256 digests before compilation. Third-party files are not vendored
or shipped. Build uses Forge offline; the experiment starts a new loopback-only
Anvil (Cancun, chain ID 31337) and accepts no external RPC or wallet key.
Signing material is generated in process and is never written to the report.

The fixture proves pre-migration legacy app signing and payment, then migrates
in place to the raw ML-DSA-65 public key while preserving address, deployed
code, balance and payment nonce. It checks ERC-1271 and a mined fixture
payment against the real Solidity verifier. Former ECDSA authorization is
denied for app signing, payment and re-entering migration. Signing is bound
to purpose, chain and account; modified payments and a replay are denied.
Payment denials are exact-revert simulations on the local EVM. Positive
payments are mined with balance deltas; the omission control mines an old-key
payment on a separate, deliberately unmigrated account.

This is a narrow one-transition demonstration, not an ERC-4337 EntryPoint
flow, product wallet, security audit, full account authority inventory or
recommendation to deploy. There is no native PQ precompile, Hegotá network,
real assets, testnet deployment, or leanSPHINCS integration. A reported gas
value is a single local measurement with the unoptimized-for-cost verification
path, not a production benchmark.
