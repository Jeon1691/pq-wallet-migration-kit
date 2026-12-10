import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = fileURLToPath(new URL("../examples/authority-transition/sdk-msa-second-report.mjs", import.meta.url));
const evidence = fileURLToPath(new URL("./fixtures/msa-second-foundry.json", import.meta.url));
const run = (file) => spawnSync(process.execPath, [script, file], { encoding: "utf8" });

test("MSA archived report distinguishes verified paths from complete retirement", () => {
  const converted = run(evidence);
  assert.equal(converted.status, 0, converted.stderr);
  assert.equal(converted.stdout, run(evidence).stdout);
  const { scenarios } = JSON.parse(converted.stdout);
  const { formerSigners, successorAuthorization, invariants } = scenarios.removed;
  assert.deepEqual(invariants, { accountAddress: "PASS", codeHash: "PASS", accountBalance: "PASS" });
  assert.deepEqual(formerSigners.map(x => x.retirement), ["UNVERIFIED", "UNVERIFIED"]);
  for (const signer of formerSigners) {
    assert.equal(signer.coverage.inventoryCount, null);
    assert.equal(signer.migrationRetirement, "UNVERIFIED");
    assert.deepEqual(signer.authorityDomains.map(x=>[x.domain,x.observedDenyCount,x.retirement]),[
      ["payment",1,"UNVERIFIED"], ["app-signature",1,"UNVERIFIED"],
      ["redelegation",0,"UNVERIFIED"], ["recovery",0,"UNVERIFIED"],
    ]);
    assert.deepEqual(signer.checks.map(x => x.action).sort(), ["erc1271", "install-validation", "userop-payment"]);
    assert.ok(signer.checks.every(x => x.observed === "deny" && x.verdict === "PASS"));
  }
  assert.equal(successorAuthorization.length, 3);
  assert.ok(successorAuthorization.every(x => x.observed === "allow" && x.verdict === "PASS"));
  assert.equal(scenarios.firstRotationOmission.rotations, 1);
  assert.equal(scenarios.firstRotationOmission.formerSigners[0].retirement, "NOT RETIRED");
  const [payment] = scenarios.firstRotationOmission.formerSigners[0].checks.filter(x => x.action === "userop-payment");
  const omitted = scenarios.firstRotationOmission.formerSigners[0];
  assert.equal(omitted.migrationRetirement, "NOT RETIRED");
  assert.equal(omitted.authorityDomains.find(x=>x.domain==="payment").retirement, "NOT RETIRED");
  assert.equal(payment.observed, "allow");
  assert.equal(payment.verdict, "FAIL");
});

test("MSA archived report rejects modified evidence without emitting a verdict", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "msa-report-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "tampered.json");
  writeFileSync(path, Buffer.concat([readFileSync(evidence), Buffer.from(" ")]));
  const result = run(path);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unexpected Foundry evidence digest/);
  assert.equal(result.stdout, "");
});
