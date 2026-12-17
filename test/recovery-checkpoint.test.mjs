import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

test("stale recovery evidence cannot inherit successful authority checks", () => {
  const fixture = fileURLToPath(new URL("../examples/authority-transition/two-chain-m0.mjs", import.meta.url));
  const {stages} = JSON.parse(execFileSync(process.execPath, [fixture, "--recovery-checkpoints"], {
    encoding: "utf8", timeout: 60_000,
  }));
  const [, home, both] = stages;
  assert.equal(home.paymentRetirement, "NOT RETIRED");
  assert.equal(home.appSignatureRetirement, "NOT RETIRED");
  assert.equal(home.recoveryCheckpoint.evidence, "rotation-not-observed");
  assert.equal(home.recoveryCheckpoint.reviewEligible, false);
  assert.equal(both.paymentRetirement, "CONFIRMED IN SCOPE");
  assert.equal(both.appSignatureRetirement, "CONFIRMED IN SCOPE");
  assert.equal(both.migrationRetirement, "UNVERIFIED");
  assert.deepEqual(both.recoveryCheckpoints.filter(row => row.reviewEligible).map(row => row.scenario), ["current"]);
  for (const row of both.recoveryCheckpoints) {
    assert.equal(row.automaticResume, false);
    assert.equal(row.recoveryRetirement, "UNVERIFIED");
  }
});
