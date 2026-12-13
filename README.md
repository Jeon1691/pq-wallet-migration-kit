# PQ Wallet Migration Kit

[![CI](https://github.com/Jeon1691/pq-wallet-migration-kit/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Jeon1691/pq-wallet-migration-kit/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Jeon1691/pq-wallet-migration-kit?include_prereleases&label=release)](https://github.com/Jeon1691/pq-wallet-migration-kit/releases)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Jeon1691/pq-wallet-migration-kit/badge)](https://scorecard.dev/viewer/?uri=github.com/Jeon1691/pq-wallet-migration-kit)
[![CodeQL](https://github.com/Jeon1691/pq-wallet-migration-kit/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/Jeon1691/pq-wallet-migration-kit/actions/workflows/codeql.yml)
[![Dependency audit](https://github.com/Jeon1691/pq-wallet-migration-kit/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/Jeon1691/pq-wallet-migration-kit/actions/workflows/security.yml)
[![SDK license: MIT](https://img.shields.io/badge/SDK%20license-MIT-blue)](LICENSE)
[![SDK release workflow](https://github.com/Jeon1691/pq-wallet-migration-kit/actions/workflows/release.yml/badge.svg)](https://github.com/Jeon1691/pq-wallet-migration-kit/actions/workflows/release.yml)
[![Node.js 26.5.0](https://img.shields.io/badge/Node.js-26.5.0-339933?logo=nodedotjs)](.node-version)

Version 0.1.1 is a local, synthetic test SDK for checking whether a smart
account retains its address after authorization changes, and which prior
credentials still work. It is not a wallet or a live migration tool. It does
not support mainnet, product backups, Hegotá, or on-chain PQ authorization. The source is
experimental; the npm package is not published.

Toolchain: Node 26.5.0, TypeScript 5.9.3, Foundry 1.5.1 (forge and anvil),
cached Solidity 0.8.30. From this directory:

```sh
npm ci --ignore-scripts
npm run setup:safe
npm run verify:local
```

The smoke test starts an Anvil process on 127.0.0.1 with an ephemeral port and
no prefunded accounts, reads its chain ID, then stops the instance. The Foundry
checks run a copy of the earlier synthetic recovery reference fixture; they do
not by themselves exercise a new-process restore. The separate Node CLI tests
exercise the synthetic end-to-end flow below. See docs/reference-fixture.sha256
for the copied inputs.

## Import the SDK or install a local tarball

Build and pack this workspace, then install the resulting tarball in a
separate Node ESM project. The package stays marked private to prevent an
accidental npm publish.

```sh
npm run build
npm pack --ignore-scripts
# In a separate Node ESM project:
npm install --offline --ignore-scripts --no-audit /path/to/pq-wallet-migration-kit-0.1.1.tgz
```

Import by package name:

```ts
import { verifyLocalMigration } from "pq-wallet-migration-kit";

const report = await verifyLocalMigration({ adapter: "independent" });
if (report.exitCode !== 0) process.exitCode = report.exitCode;
```

The API creates a disposable loopback fixture and returns a versioned report
without writing files. The reference CLI calls this same API and adds report
files. Use `control: "omit-retirement"` or `control: "reject-recovery"` for
the built-in controls. Invalid configuration rejects with `TypeError`;
verification failures are report code 1 and unavailable evidence is code 2.
Runtime prerequisites still include Foundry and the pinned local compiler.
Node helpers use `~/.foundry/bin` and never search `PATH`. If you installed
Foundry elsewhere, set `PQKIT_FOUNDRY_BIN` to its trusted absolute bin directory.
Synthetic worker inputs are sent over bounded standard input, not passed by
file path or placed in a worker's argument list.
See [the adapter contract](docs/adapter-contract.md) and the
[separate TypeScript consumer](examples/sdk-consumer/run.mts). This proves a
local import, not npm distribution, external-team adoption or a frozen API.
The Safe fixture remains a separate CLI scenario.

## Verify a post-quantum signature off chain

`verifyMlDsa65Signature({ publicKey, message, signature, context })` verifies
pure external ML-DSA-65 (FIPS 204) using the pinned Node runtime's native
crypto. Pass byte arrays: a 1,952-byte raw public key, the original message
(not a pre-hash), a 3,309-byte raw signature, and an optional context of at
most 255 bytes (empty by default). The result attests only that those bytes
verify under that public key. The caller must separately establish whether
the key belongs to the intended party and what the signed message authorizes.

```sh
npm run build
node --test test/pq-signature.test.mjs
```

The test checks all 15 [NIST ACVP group-3 verification vectors](test/fixtures/nist-ml-dsa-65/README.md),
plus local altered-input and length checks. This is not formal FIPS validation.
This API does not add a production Solidity validator, ERC-4337 integration,
or Ethereum leanXMSS/leanSPHINCS support. The separate [local EVM example](examples/pq-evm/README.md)
tests a single synthetic ECDSA-to-ML-DSA-65 migration on Anvil. The [ERC-4337 fork example](examples/pq-entrypoint/README.md)
also exercises deployed EntryPoint v0.8 code at pinned mainnet, Sepolia and
Hoodi blocks without broadcasting to any public chain.

## Run the v0.1 fixture

```sh
npm run verify -- verify --scenario reference-local --out artifacts/baseline
npm run verify -- verify --scenario reference-local --out artifacts/no-retirement --control=omit-retirement
```

The second command is a deliberate negative control: exit 1 and MIG-02 FAIL
are the expected results. Use `--control=reject-recovery` for a confirmed
on-chain rejection (MIG-01 FAIL, MIG-02 NOT TESTED). Exit 0 means both
checks and the baseline passed; exit 2 means the harness could not verify
them. Read the directory printed as `REPORT_DIR=` for this run only. JSON
and Markdown are published together under a new run directory; previous
reports remain untouched. Reports include the fixture source and bytecode
hashes plus tool versions when available.

The fresh worker uses a temporary home and a private, short-lived **synthetic
role manifest**, with the original process state unavailable. Anvil's unlocked
test accounts stand in for signing devices; no wallet seed, true product
backup, independent wallet implementation, or PQ cryptography is tested.
The worker performs actual local approvals, and the runner checks state and
receipts from the node outside it. App-signature, redelegation and separate
re-enrollment are NOT TESTED in this CLI.

## Adapter draft

Use `--adapter=reference` (default) or `--adapter=independent` to use
two separate synthetic implementations with the same verdict engine. See
[the draft interface and example](docs/adapter-contract.md). This is evidence
that the boundary works for two bundled fixtures, not external wallet
adoption or cross-format backup recovery.

## External implementation check: Safe 1.4.1

```sh
npm ci
npm run setup:safe
npm run verify -- verify --scenario safe-local --out artifacts/safe
npm run verify -- verify --scenario safe-local --out artifacts/safe --control=omit-retirement
```

`setup:safe` retrieves the pinned official release package; the CLI does not
need external connectivity once the fixture is installed. It verifies the
integrity of the package, and the Safe runner verifies both artifact hashes
again at run time. The upstream Safe implementation and proxy run unchanged
on a disposable local Anvil chain. The test configures a 2-of-3 Safe, exports
only ephemeral test credentials of two unchanged owners to a fresh worker,
and changes the operational owner at the original proxy address. The worker
never receives the old or new operational signer's private key. Payment
before rotation uses the old signer plus a guardian; after rotation it uses
the new signer plus the same guardian. The negative check keeps the guardian
and replaces only the operational signer with the old one. The omitted-
rotation control is expected to exit 1.

This is an upstream smart-account integration check, not Safe Wallet UI,
Safe Transaction Service, a product backup format, Safe team validation, or
Hegotá/PQC verification. Safe-specific evidence decoding is in its own
scenario, with the same verdict contract as the reference scenario. Safe-specific execution is available from source, not from the tarball.

## Second restore from a new synthetic backup

```sh
npm run verify -- verify --scenario reference-local --out artifacts/second-restore --second-restore
npm run verify -- verify --scenario reference-local --out artifacts/second-restore --second-restore --adapter=independent
npm run verify -- verify --scenario reference-local --out artifacts/second-restore --second-restore --control=stale-second-backup
```

The last command intentionally exits 1. In the SDK the equivalent is
`verifyLocalMigration({ secondRestore: true })` (optionally with a bundled
adapter or the stale backup control). This scenario uses two different worker
processes and temporary homes on the same disposable local chain; the second
worker receives the new generation-1 synthetic backup, not prior worker state.
It checks the same account and deployed code, unchanged recovery balance, a
payment by the newest signer, and both payment and re-enrollment denials for
the previous two signers. Backup contents are not included in the report.
This is fixture-only, not production backup portability or a multi-wallet
conformance claim.

### Two owner rotations on the Safe fixture (source workspace only)

```sh
npm run verify -- verify --scenario safe-local --out artifacts/safe-second --second-restore
npm run verify -- verify --scenario safe-local --out artifacts/safe-second --second-restore --control=omit-second-rotation
```

The Safe 1.4.1 proxy and 2-of-3 threshold stay the same; the same two
synthetic co-owners authorize each replacement from separate worker
processes. The newest owner plus a co-owner can pay; both former owner
pairs are denied in the observed state. The control intentionally skips
only the second swap and exits 1 because the intermediate owner can still
pay. This is owner replacement on the local fixture, not permanent
re-enrollment prevention, a Safe app backup restore, or a portable npm
package feature.

## Read the authority results

`evaluateAuthorityCoverage` reports two distinct retirement verdicts:

- `retirement` is the legacy verdict for the declared inventory. It can be
  `CONFIRMED IN SCOPE` for a single fully checked payment binding.
- `migrationRetirement` is the stricter verdict for payment, app signatures,
  redelegation, and recovery. The same payment-only report is `UNVERIFIED`
  here. A surviving permission is `NOT RETIRED` even if other paths are
  untested. `CONFIRMED IN SCOPE` requires complete denials across all four
  domains for that credential and snapshot, not a guarantee about other
  accounts, permissions, or later state.

For a migration gate, read only `migrationRetirement`. Older reports can
have the same `schemaVersion` without this field; never fall back to the
legacy verdict. Treat a missing or unrecognized value as `UNVERIFIED`:

```js
function readMigrationRetirement(report) {
  const verdict = report?.migrationRetirement;
  if (verdict === "NOT RETIRED" || verdict === "CONFIRMED IN SCOPE") {
    return verdict;
  }
  return "UNVERIFIED";
}

const legacyPaymentReport = {
  schemaVersion: 1,
  retirement: "CONFIRMED IN SCOPE",
};
// false: do not pass the whole-migration gate for payment-only evidence.
const passed = readMigrationRetirement(legacyPaymentReport) === "CONFIRMED IN SCOPE";
```

For the pinned MSAAdvanced contract test and archived JSON converter, see the
[authorization examples](examples/authority-transition/README.md). Archived
conversion and an independent fresh contract run are different evidence.

The public tree contains source, synthetic test fixtures, and an archived
synthetic Foundry test report. No live wallet, test deployment, credentials,
product backups, or vendored Safe binaries are required or distributed here.

## License

The SDK is [MIT-licensed](LICENSE). The source-only Alchemy conformance
fixture retains its [separate GPL-3.0-or-later notice](LICENSES/README.md).


## Release automation

CI checks pull requests and updates to `main`. For a GitHub prerelease, the
maintainer pushes a `vMAJOR.MINOR.PATCH` tag on a commit already in `main`,
with the matching `package.json` version. The release workflow audits and
tests the tagged source, builds a tarball, verifies its contents and a separate
local installation, and publishes the tarball with its SHA-256 checksum.
It does not publish to npm. Existing releases are not overwritten.

To validate a tag without publishing, run the **SDK release** workflow
manually with that existing tag. The resulting package is an Actions artifact;
the publish job is skipped.
