import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { evaluateAuthorityCoverage } from "pq-wallet-migration-kit";

// Translate reviewed assertions in this exact archive, not arbitrary Foundry output.
const inputHash = "b8e26f6972975d24c8d9b7e2b985614224afe2d93cd0f0a2c3e4cf41df1c512d";
const fixtureHash = "2f0092c9ce421b14d038fe9b2770b6a7c7b77548c04ba2f61be314e1053d4f02";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const [path, ...extra] = process.argv.slice(2);
assert.ok(path && !extra.length, "Pass exactly one pinned MSA Foundry JSON file");
const archive = readFileSync(path);
assert.equal(digest(archive), inputHash, "Unexpected Foundry evidence digest");
assert.equal(digest(readFileSync(new URL("./MigrationKitLocal.t.sol", import.meta.url))),
  fixtureHash, "Test fixture changed: review assertions before translating");

const base = "test/advanced/MigrationKitLocal.t.sol:";
const firstSuite = base + "MigrationKitLocalTest";
const secondSuite = base + "MSASecondTransitionTest";
const normal = "test_SecondTransitionAllScopedPaths()";
const omission = "test_PaymentOmitRemovalControl()";
const firstTests = [
  "test_AppSignaturePolicy()",
  "test_OldSignerCannotManageModulesAfterReplacement()",
  "test_PaymentNormal()",
  omission,
];
const parsed = JSON.parse(archive);
assert.deepEqual(new Set(Object.keys(parsed)), new Set([firstSuite, secondSuite]));
for (const [suite, expected] of [[firstSuite, firstTests], [secondSuite, [...firstTests, normal]]]) {
  const results = parsed[suite]?.test_results;
  assert.deepEqual(new Set(Object.keys(results ?? {})), new Set(expected), "Unexpected Foundry test set");
  for (const name of expected) assert.equal(results[name]?.status, "Success", suite + "/" + name);
}

const actions = ["userop-payment", "erc1271", "install-validation"];
const prefix = (suite, test) => "sha256:" + inputHash + "#" + suite + "/" + test;
const afterTwo = prefix(secondSuite, normal);
const afterOne = prefix(firstSuite, omission);
const assess = (source, snapshot, credentialRef, role, observed, checks = actions, expected = observed) =>
  evaluateAuthorityCoverage({
    accountRef: "msa-local/account1",
    credentialRef,
    snapshotRef: source + "/" + snapshot,
    inventory: { status: "not-enumerated" },
    checks: checks.map(action => ({
      role, action, expected, observed,
      // install-validation is an administration check. This fixture does not establish it as
      // a redelegation or recovery test, so it stays unclassified: an allow still makes
      // retirement and migrationRetirement NOT RETIRED, but the check is not counted
      // in any authorityDomains entry.
      ...(action === "userop-payment" ? {domain:"payment"} : {}),
      ...(action === "erc1271" ? {domain:"app-signature"} : {}),
      evidenceRef: source + "/" + role + "/" + action,
    })),
  });

const first = assess(afterTwo, "after-second-rotation", "first-signer", "removed-first-validator", "deny");
const intermediate = assess(afterTwo, "after-second-rotation", "intermediate-signer", "removed-intermediate-validator", "deny");
const successor = assess(afterTwo, "after-second-rotation", "latest-signer", "latest-validator", "allow");
const retained = assess(afterOne, "after-first-rotation", "first-signer", "retained-first-validator",
  "allow", ["userop-payment"], "deny");

console.log(JSON.stringify({
  schemaVersion: 1,
  implementation: "ERC-7579 MSAAdvanced 0.3.1",
  upstreamCommit: "99cbd34479b9d125651316ff2d92f38611ddf665",
  evidence: { inputSha256: inputHash, fixtureSha256: fixtureHash },
  scope: "Pinned local Foundry assertions; each case is isolated. Successor operations use restored branches from the second-rotation checkpoint.",
  notTested: ["product-backup-recovery", "all-permission-inventory", "future-reenrollment",
    "direct-runtime-payment", "second-rotation-omission"],
  scenarios: {
    removed: {
      test: normal,
      rotations: 2,
      invariants: { accountAddress: "PASS", codeHash: "PASS", accountBalance: "PASS" },
      invariantsEvidenceRef: afterTwo,
      formerSigners: [first, intermediate],
      successorAuthorization: successor.checks,
    },
    firstRotationOmission: { test: omission, rotations: 1, formerSigners: [retained] },
  },
}, null, 2));
