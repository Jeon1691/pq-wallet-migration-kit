import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { evaluateAuthorityCoverage } from "pq-wallet-migration-kit";

// Versioned translation for this specific Foundry run, not a generic JSON oracle.
// Regenerating evidence requires reviewing the fixture assertions and re-pinning both inputs.
const inputHash = "39a610accb0aa7cf806b0b8ea99e9cddebd5e2172b6484646e8463f9acb91b04";
const fixtureHash = "48747b25c470a50024a9ba500e05865357e55fd5f3b4afc5c2d275946165ffe2";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const [path, ...unexpected] = process.argv.slice(2);
assert.ok(path && !unexpected.length, "Pass exactly one pinned Alchemy Foundry JSON file");
const artifact = readFileSync(path);
assert.equal(digest(artifact),inputHash,"Unexpected Foundry evidence digest");
assert.equal(digest(readFileSync(new URL("./AlchemyMigrationConformance.t.sol",import.meta.url))),fixtureHash,
  "Test fixture changed: review assertions before translating");
const suite = "test/account/MigrationConformance.t.sol:AlchemySecondTransitionTest";
const tests = JSON.parse(artifact)[suite]?.test_results;
const normal = "test_SecondTransitionAllScopedPaths()";
const control = "test_SecondTransitionWithRetainedAppRole()";
assert.deepEqual(new Set(Object.keys(tests ?? {})), new Set([normal, control]),"Unexpected Foundry test set");

function scenario(test,keepApp) {
  assert.equal(tests[test]?.status,"Success",test);
  const prefix = "sha256:" + inputHash + "#" + suite + "/" + test;
  const make = (role,action,decision) => ({
    role,action,expected:decision,observed:decision,
    // install-validation is an administration check. This fixture does not establish it as
    // a redelegation or recovery test, so it stays unclassified: an allow still makes
    // retirement and migrationRetirement NOT RETIRED, but the check is not counted
    // in any authorityDomains entry.
    ...(action === "userop-payment" ? {domain:"payment"} : {}),
    ...(action === "erc1271" ? {domain:"app-signature"} : {}),
    evidenceRef:prefix + "/" + role + "/" + action,
  });
  const checksFor = (role,decision) => ["userop-payment","erc1271","install-validation"]
    .map((action)=>make(role,action,decision));
  const assess = (credentialRef,checks) => evaluateAuthorityCoverage({
    accountRef:"alchemy-local/account1",
    credentialRef,
    snapshotRef:prefix + "/after-second-rotation",
    // The fixture asserts selected paths. It is not an authorization inventory.
    inventory:{status:"not-enumerated"},
    checks,
  });
  const first = assess("first-signer",[
    ...checksFor("removed-first-validation","deny"),
    make("separate-app-validation","erc1271",keepApp ? "allow" : "deny"),
  ]);
  const intermediate = assess("intermediate-signer",checksFor("removed-intermediate-validation","deny"));
  const successor = assess("latest-signer",checksFor("latest-validation","allow"));
  assert.equal(first.retirement,keepApp ? "NOT RETIRED" : "UNVERIFIED");
  assert.equal(intermediate.retirement,"UNVERIFIED");
  assert.equal(first.migrationRetirement,keepApp ? "NOT RETIRED" : "UNVERIFIED");
  assert.equal(first.authorityDomains.find(x=>x.domain==="app-signature").retirement,
    keepApp ? "NOT RETIRED" : "UNVERIFIED");
  assert.ok([first,intermediate,successor].every((r) =>
    r.coverage.inventoryCount === null && r.checks.every((c)=>c.verdict==="PASS")));
  return {test, formerSigners:[first,intermediate], successorAuthorization:successor.checks};
}

console.log(JSON.stringify({
  schemaVersion:1,
  implementation:"Alchemy Modular Account 2.0.1",
  upstreamCommit:"efab648bd91f79685571af7fa88171e3c142f2f6",
  evidence:{inputSha256:inputHash,fixtureSha256:fixtureHash},
  scope:"Pinned local Foundry assertions; paths share a checkpoint within each scenario, not across scenarios",
  notTested:["product-backup-recovery","all-permission-inventory","future-reenrollment","second-rotation-runtime-payment"],
  scenarios:{removed:scenario(normal,false),retainedApp:scenario(control,true)},
},null,2));
