# Wallet adapter contract (private v1 draft)

The runner operates **only** on a disposable local fixture. This is not a
production wallet, a public SDK promise, or a wallet-style security audit.

| Input | Operation | Return |
| --- | --- | --- |
| Synthetic account and recovery role identifiers | `exportBackup(setup)` | Opaque bytes in the adapter's own fixture backup format |
| Backup bytes, successor, local port, expected fixture generation, cancellation signal | `restore(request)` | Ordered submitted approval hashes, including a rejected approval if submitted |
| Synthetic account, signer, recipient, amount in wei, local port, cancellation signal | `submitPayment(request)` | Submitted payment hash |

An adapter is not a source of verdicts. The runner reads each transaction
and its canonical local block and receipt through its own RPC, checks that
sender, target, calldata, zero value, and block match the intended operation,
and then checks on-chain authority and balance. Old-key probes and controls
are owned by the runner. Throw for infrastructure errors, but return the hash
of an included rejected approval so the runner can distinguish FAIL from ERROR.

The reference adapter uses the original Node worker and its manifest.
The independent example uses its own process, a different backup encoding,
and its own minimal RPC and fixed fixture ABI encoding. It does not import the
runner, the reference worker, or the reference RPC helpers. Both start fresh
recovery processes and use Anvil's unlocked synthetic roles. Neither exports
a real credential, models production wallet custody, or proves portability
of one adapter's private backup format to the other.

```sh
npm run verify -- verify --scenario reference-local --out artifacts/adapters --adapter=reference
npm run verify -- verify --scenario reference-local --out artifacts/adapters --adapter=independent
npm run verify -- verify --scenario reference-local --out artifacts/adapters --adapter=independent --control=omit-retirement
```

The last command intentionally returns exit 1. Use REPORT_DIR from each run.
A trusted, in-process TypeScript consumer can import `WalletAdapter` and pass
`{ adapter }` to `verifyLocalMigration`. It must implement contract version 1
and supply a short lowercase adapter ID (letters, digits, hyphens; start with
a letter). The SDK accepts adapter and control options only; it does not accept
a configured RPC endpoint, an existing wallet, or a product backup. The
adapter is caller-supplied code, not a sandbox, so do not pass untrusted modules.
The CLI intentionally accepts only the bundled adapters, with no dynamic module
loader. Public distribution, real-wallet restore and Hegotá remain out of scope.

## Authority coverage reporting

`evaluateAuthorityCoverage(input)` is a pure reporting helper. It accepts
normalized observations, not URLs or wallet exports, and never verifies the
origin of the supplied evidence references. Use one account, credential, and
snapshot/test scope per report. Different role/action bindings need separate
rows, even if they share a signer. Each row separates the expected decision
from the observed decision and from the resulting test verdict.

- An observed allow means **NOT RETIRED** even if it was expected and all
  executed checks pass.
- An unenumerated inventory has a `null` count. Denials alone leave retirement
  **UNVERIFIED** in that case, as does missing evidence within a known inventory.
- **CONFIRMED IN SCOPE** requires an enumerated inventory and a deny on every
  inventoried role/action, or an independently evidenced empty inventory.
  Neither proves that future states or outside applications reject the signer.

The [archive consumer](../examples/authority-transition/sdk-archived-report.mjs)
reads the existing synthetic outputs from four configurations. Supply the
pinned comparison, MSA, expanded Safe, Ambire, and Alchemy JSON files in that
order after building. It does not start a chain or assert a shared snapshot
across distinct tests. Second restore, live wallets and Hegotá are not covered.

### Optional second restore (bundled adapters only)

The runner exports a new synthetic backup after it verifies generation 1.
The second export sets `RecoverySetup.generation` to `"1"` and both bundled
workers require the same generation when importing that backup. The verified
generation advances to 2 after both recovery factors approve. The stale
control intentionally imports the original generation-0 backup after the first
transition and independently verifies the on-chain rejection. Custom adapters,
the Safe scenario, and previous one-transition negative controls are not
supported together with `secondRestore`.
