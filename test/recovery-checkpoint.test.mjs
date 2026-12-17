import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const fixture = fileURLToPath(new URL("../examples/authority-transition/two-chain-m0.mjs", import.meta.url));
const runFixture = mode => JSON.parse(execFileSync(process.execPath, [fixture, ...mode], {
  encoding: "utf8", timeout: 60_000,
}));

test("stale recovery evidence cannot inherit successful authority checks", () => {
  const {stages} = runFixture(["--recovery-checkpoints"]);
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

test("fixture uses one disposable signer across chains but generates a new one per run", () => {
  const chainCredentials = () => runFixture([]).stages[0].chains.map(chain => chain.credentialRef);
  const [home, remote] = chainCredentials();
  const [rerunHome, rerunRemote] = chainCredentials();
  assert.equal(home, remote);
  assert.equal(rerunHome, rerunRemote);
  assert.notEqual(home, rerunHome);
});
