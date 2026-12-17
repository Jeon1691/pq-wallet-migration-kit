# Same-address authority transition: Safe and modular accounts

Local research only. These tests do not migrate a live account, exercise a production wallet backup, demonstrate PQ signatures, or prove an EOA key is retired. The common evaluator consumes implementation-specific **observations**; it does not assume that a Safe receipt and an EntryPoint validation refusal are the same kind of result.

## Shared payment checks

1. The old signer can make the measured payment before the change.
2. The account address remains the same and a separate operation authorized by the new signer pays the recipient.
3. The old signer is rejected for that payment after the change, without modifying recipient balance, account balance or the relevant nonce.
4. A deliberate omission must leave the old signer able to pay, so the retirement check cannot pass just because every old-signer attempt always fails.

Safe 1.4.1: existing two-of-three fixture with pinned upstream bytecode and an unchanged co-signer across the old/new comparison. Safe skips the owner swap in its omission case. The MSA omission case installs the successor but keeps the old validator registered. The omission cases therefore serve the same diagnostic purpose but are not byte-for-byte equivalent. Safe uses its policy check and a failed transaction receipt; MSA uses ERC-4337 EntryPoint validation and account state. Neither result establishes retirement outside the tested path.

## Re-run

From the Migration Kit root, use a temporary checkout of [ERC-7579 reference implementation](https://github.com/erc7579/erc7579-implementation/tree/99cbd34479b9d125651316ff2d92f38611ddf665). The test adds only a local Solidity test file; upstream account and helper sources remain unchanged. The validator in the test fixture verifies synthetic ECDSA signatures and is not a production module. Use Node 26.5.0, pnpm 9.15.4, Foundry 1.5.1 and a provisioned solc 0.8.30. Install the pinned dependencies first, then disable external network access for testing, retaining loopback for the Safe test.

```sh
KIT="$PWD"
MSA="$(mktemp -d)/msa"
OUT="$(mktemp -d)"
git clone https://github.com/erc7579/erc7579-implementation.git "$MSA"
git -C "$MSA" checkout --detach 99cbd34479b9d125651316ff2d92f38611ddf665
(cd "$MSA" && pnpm install --frozen-lockfile --ignore-scripts)
npm ci
npm run setup:safe
cp examples/authority-transition/MigrationKitLocal.t.sol "$MSA/test/advanced/"

# From this point the only RPC used is the kit's local Anvil loopback.
npm run build --silent
node dist/cli.js verify --scenario safe-local --out "$OUT/safe" > "$OUT/normal.log"
rc=0
node dist/cli.js verify --scenario safe-local --out "$OUT/safe" --control=omit-retirement > "$OUT/control.log" || rc=$?
test "$rc" = 1 || exit 1
(cd "$MSA" && forge test --offline --use 0.8.30 --optimize --match-contract MigrationKitLocalTest -vv --json) > "$OUT/msa.json"
normal="$(sed -n 's/^REPORT_DIR=//p' "$OUT/normal.log")"
control="$(sed -n 's/^REPORT_DIR=//p' "$OUT/control.log")"
node "$KIT/examples/authority-transition/compare.mjs" "$normal/report.json" "$control/report.json" "$OUT/msa.json"
```

MSA also checks ERC-1271 on the same synthetic challenge before/after replacement and compares module-installation authority before/after using the original module. A second recovery is not tested. The Safe fixture does not test ERC-1271, management or a second recovery here. The independent comparison refers to two account implementations, not reproduction by a separate team. MSA was verified on macOS; the previously recorded Debian rerun was for Safe only.

## Extended authorization-path checks

The original comparison above is unchanged. The following isolated conformance checks
are separate from the original common payment evaluator.

| Fixture | Paths observed | Omission control |
| --- | --- | --- |
| Safe 1.4.1 + CompatibilityFallbackHandler | ERC-1271 and enabling a fixture module (separate from the original payment scenario) | Skip entire owner swap |
| Ambire v2 non-7702 proxy | Direct-sender payment, ERC-1271, and changing a fixture privilege | Install successor and retain old privilege |
| Alchemy Modular Account 2.0.1, full modular account | EntryPoint v0.7 UserOp payment, direct runtime payment, ERC-1271, and installing a fixture validation role | Install successor and retain old validation role |

For each selected path, the old authority is exercised before transition, denied after
its removal, and the successor is exercised after transition. The omission controls
confirm the former authority remains usable when not removed. The Alchemy app-only
control additionally shows that leaving a separately configured app-only entity for
the same signer installed intentionally preserves that specific app authorization.

Run from the Kit root after compiling with `npm run build`. For Safe, use the verified
npm tarball retained from `npm pack @safe-global/safe-contracts@1.4.1 --ignore-scripts`
and the existing `npm run setup:safe` fixtures. For Ambire, use a clean checkout of
`550990f7d49e839693ee6421e49cda746212b1b6` and an isolated directory containing npm
`solc@0.8.19` installed with lifecycle scripts disabled. For Alchemy, use a clean checkout
of `efab648bd91f79685571af7fa88171e3c142f2f6` with pinned submodules and run
`pnpm install --frozen-lockfile --ignore-scripts` before disabling external network.
Use a fresh output directory, and permit localhost only for the Node/Anvil runs.

~~~sh
node examples/authority-transition/expanded-local.mjs safe "$OUT/safe-paths.json" "$SAFE_TGZ"
node examples/authority-transition/expanded-local.mjs ambire "$OUT/ambire.json" "$AMBIRE" "$SOLC_DIR"
cp examples/authority-transition/AlchemyMigrationConformance.t.sol "$ALCHEMY/test/account/"
(cd "$ALCHEMY" && forge test --offline --match-contract MigrationConformanceTest --json) > "$OUT/alchemy.json"
~~~

The two Node runs count assertion groups, while the Alchemy JSON counts Foundry test
functions. Do not add these values into a single coverage metric. These local results
do not verify actual backup import, repeated recovery, relayed Ambire execution,
unlisted modules, PQ cryptography, Hegotá or live accounts.

## Alchemy two rotations: SDK report from the pinned local run

The two `AlchemySecondTransitionTest` cases compare ERC-4337 payments, ERC-1271
app signatures, and installation of a fixture validation role after two
same-address rotations. The positive operations run on branches restored to
the post-rotation checkpoint. Both removed validation roles fail on all three
tested paths. The intentional retention case keeps the first signer's separate
app-only role, not its payment role. Role installation is an administration
check, not backup recovery.

From the kit root, use the preserved Foundry JSON:

```sh
npm run build
node examples/authority-transition/sdk-alchemy-second-report.mjs \
  artifacts/modular-second-20261210.VBrJju/alchemy.json
```

The translator checks the exact evidence and fixture SHA-256 digests and lists
the two expected passing cases. It maps the assertions in that particular
fixture, not arbitrary Foundry results. A new run may change elapsed times in the
JSON and must not silently substitute for the frozen file. These local digests
do not authenticate evidence origin. SDK v1 returns `NOT RETIRED` when the
retained app role still authorizes the first signer. Where all checked paths
are denied, retirement remains `UNVERIFIED` because the full authorization
inventory is not established. The output is not bundled in the npm package.

## MSAAdvanced two rotations: SDK report from the pinned local run

From the kit root, translate the preserved synthetic Foundry result:

```sh
npm run build
node examples/authority-transition/sdk-msa-second-report.mjs \
  test/fixtures/msa-second-foundry.json
node --test test/msa-second-report.test.mjs
```

The translator checks the frozen JSON and Solidity fixture SHA-256 before
accepting the exact suite and passing test names. Two independent conversions
are byte-identical; even a whitespace edit to the evidence must be rejected.
The fixture tests can be run again on the pinned MSA upstream revision with
`forge test --offline --use 0.8.30 --optimize --match-path 'test/advanced/MigrationKitLocal.t.sol' --json`
from the prepared MSA checkout described above. A fresh Foundry output contains
runtime metadata and does not replace the frozen evidence used by this translator.

| Same SDK report semantics | MSAAdvanced | Alchemy |
| --- | --- | --- |
| Normal, two rotations | Both former signers denied on ERC-4337 payment, ERC-1271 and validator installation; both `UNVERIFIED` | Same scoped paths and retirement status |
| Retention control | First-rotation-only omission leaves former payment authorization: path `FAIL`, signer `NOT RETIRED` | Separate app-only role deliberately retained after two rotations: path `PASS` against the control expectation, signer `NOT RETIRED` |

The two omission controls are not equivalent and do not share a snapshot.
Neither fixture establishes full role inventory, product backup recovery, or
denial of future re-enrollment. This archived report is a development example,
not an npm-package feature or an independent reproduction of the MSA chain run.

### Two-chain payment retirement (M0)

Run `npm run build && node examples/authority-transition/two-chain-m0.mjs`
with the repository's pinned Node and installed Foundry/solc. It starts two
isolated loopback Anvil chains (31337 and 31338) and deploys the same synthetic
payment contract address on both. Each run creates a fresh in-memory wallet
pair, reused only across those two chains. Neither chain exposes unlocked
accounts. No external RPC, real keys, or funds are used.

The example records expected/observed decisions, chain-qualified receipts and
block hashes, and verifies positive controls and recipient balance changes.
Before rotation and after home-only rotation, at least one chain still accepts
the former key: the expectation can pass while retirement remains
`NOT RETIRED`. After rotating both, payment is `CONFIRMED IN SCOPE` and whole
migration remains `UNVERIFIED`. App signatures, re-delegation and recovery
are not tested. Independent local rotation models pending propagation; this
does not test a bridge, live rollup, PQ signature, or propagation deadline.

### Add app-signature authority (M1)

Pass `--app-signatures` to the same command after building. This adds
block-hash-pinned EIP-1271 calls against the synthetic account on both chains.
Each chain and stage gets a distinct EIP-712 challenge; the app builds the
expected digest with the chain ID and verifying contract. Each observation
checks the former and replacement keys, plus signatures from the active key for
the wrong chain domain and for a different challenge. The fixture only checks
the expected digest supplied by the app; it does not enforce domain, expiry or
replay policy on its own. This is local ECDSA-backed interoperability
coverage, not PQ verification.

After home-only rotation the former key still authorizes app signatures on
the remote chain. After both rotate, payment and app-signature authority are
confirmed retired within the tested scope; redelegation and recovery remain
unverified, so the whole migration is still `UNVERIFIED`.

### Stale recovery checkpoint conformance (two loopback chains)

```sh
npm run build --silent
node examples/authority-transition/two-chain-m0.mjs --recovery-checkpoints
```

Uses synthetic Anvil accounts and the same two-chain payment and EIP-1271
controls as the app-signature example. The fixture stores synthetic checkpoint
files temporarily and restores them as untrusted input. Each chain's checkpoint
must match the **current finalized** block number and hash, configured chain
and wallet, and expected replacement owner. The fixture queries the same
configured local RPC for live state, independently of the backup; it does not
consult a second RPC provider. The exact-block policy deliberately fails closed when
finality advances, even if the owner did not change. Anvil simulates finality;
the example trusts its two local RPC processes, not a production oracle.

Home-only rotation cannot admit evidence for review. After both chains rotate,
payment and app signatures can be confirmed in scope even when restored
checkpoint evidence is stale, missing, mismatched or cannot be refreshed.
Only matching fresh evidence is eligible for human recovery review. The existing
authority evaluator does not receive checkpoint evidence and is unchanged. No case runs a
restore, resumes automatically, or confirms recovery-key retirement; the SDK's
whole-migration verdict remains `UNVERIFIED`. The example does not attest
backup provenance, delivery, re-delegation, or multi-chain atomicity.

Malformed JSON aborts the file restore before admission; valid JSON with an
invalid checkpoint structure is rejected as `invalid`. Matching a checkpoint
does not prove the RPC is honest, establish a wall-clock freshness bound for
that RPC's finalized head, or verify the backup's provenance. The canonical lookup mismatch control is
simulated at the RPC response boundary, not by inducing a real chain reorg.
