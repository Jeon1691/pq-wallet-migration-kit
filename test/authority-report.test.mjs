import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAuthorityCoverage } from "pq-wallet-migration-kit";

const context = {accountRef:"fixture-account",credentialRef:"former-signer",snapshotRef:"post-transition"};
const payment = {role:"payment-role",action:"payment",expected:"deny",observed:"deny",evidenceRef:"fixture/payment"};
const app = {role:"separate-app-role",action:"erc1271",expected:"allow",observed:"allow",evidenceRef:"fixture/app"};
const recovery = {role:"recovery-role",action:"recovery",expected:"deny",observed:"not-tested"};
const input = (checks, inventory={status:"not-enumerated"}) => ({...context, checks, inventory});

test("all observed expectations can pass while a separate signer role remains active", () => {
  const r = evaluateAuthorityCoverage(input([payment,app,recovery]));
  assert.deepEqual(r.checks.map(c=>c.verdict),["PASS","PASS","NOT TESTED"]);
  assert.equal(r.coverage.status,"partial");
  assert.equal(r.coverage.inventoryCount,null);
  assert.equal(r.retirement,"NOT RETIRED");
});

test("matching observed denials do not make unenumerated authority disappear", () => {
  const r = evaluateAuthorityCoverage(input([payment]));
  assert.equal(r.checks[0].verdict,"PASS");
  assert.equal(r.coverage.inventoryCount,null);
  assert.equal(r.retirement,"UNVERIFIED");
});

test("bounded retirement requires every inventoried path to be denied", () => {
  const inventory = {status:"enumerated",evidenceRef:"fixture/inventory",bindings:[
    {role:payment.role,action:payment.action}, {role:recovery.role,action:recovery.action},
  ]};
  assert.equal(evaluateAuthorityCoverage(input([payment],inventory)).retirement,"UNVERIFIED");
  assert.equal(evaluateAuthorityCoverage(input([payment,recovery],inventory)).retirement,"UNVERIFIED");
  const r = evaluateAuthorityCoverage(input([payment,{...recovery,observed:"deny",evidenceRef:"fixture/recovery"}],inventory));
  assert.equal(r.retirement,"CONFIRMED IN SCOPE");
  assert.equal(r.coverage.status,"complete");
  assert.equal(r.coverage.inventoryCount,2);
  assert.equal(r.snapshotRef,context.snapshotRef);
});

test("even an empty enumerated inventory is not contradictory or missing evidence", () => {
  const inventory = {status:"enumerated",evidenceRef:"fixture/empty-inventory",bindings:[]};
  const r = evaluateAuthorityCoverage(input([],inventory));
  assert.equal(r.coverage.inventoryCount,0);
  assert.equal(r.retirement,"CONFIRMED IN SCOPE");
  assert.throws(()=>evaluateAuthorityCoverage(input([app],inventory)), /outside/);
});

test("malformed or contradictory evidence cannot pass", () => {
  assert.throws(()=>evaluateAuthorityCoverage(input([payment,payment])), /Duplicate/);
  assert.throws(()=>evaluateAuthorityCoverage(input([{...payment,evidenceRef:undefined}])), /evidence reference/);
  assert.throws(()=>evaluateAuthorityCoverage(input([{...payment,observed:"bogus"}])), /observation/);
  const r = evaluateAuthorityCoverage(input([{...payment,observed:"allow"}]));
  assert.equal(r.checks[0].verdict,"FAIL");
  assert.equal(r.retirement,"NOT RETIRED");
});

test("a failed observation remains ERROR even if inventory is complete", () => {
  const report = evaluateAuthorityCoverage(input([{...payment,observed:"error"}],{
    status:"enumerated",evidenceRef:"fixture/inventory",bindings:[payment],
  }));
  assert.equal(report.coverage.status,"partial");
  assert.deepEqual(report.coverage.missingBindings,[{role:payment.role,action:payment.action}]);
  assert.equal(report.checks[0].verdict,"ERROR");
  assert.equal(report.retirement,"UNVERIFIED");
});

const scopedPayment = {...payment,domain:"payment"};
const scopedApp = {...app,domain:"app-signature"};
const scopedRecovery = {...recovery,domain:"recovery",observed:"deny",evidenceRef:"fixture/recovery"};
const scopedRedelegation = {role:"delegate",action:"replace-delegate",domain:"redelegation",expected:"deny",observed:"deny",evidenceRef:"fixture/delegate"};
const domains = report => Object.fromEntries(report.authorityDomains.map(x => [x.domain,x.retirement]));

test("retained app rights take precedence over missing evidence and denied payment", () => {
  const report = evaluateAuthorityCoverage(input([scopedPayment,scopedApp]));
  assert.deepEqual(domains(report),{payment:"UNVERIFIED","app-signature":"NOT RETIRED",redelegation:"UNVERIFIED",recovery:"UNVERIFIED"});
  assert.equal(report.migrationRetirement,"NOT RETIRED");
  assert.equal(report.checks[1].verdict,"PASS");
});

test("only enumerated, classified, observed denials verify all four authority domains", () => {
  const checks = [scopedPayment,{...scopedApp,expected:"deny",observed:"deny"},scopedRedelegation,scopedRecovery];
  const bindings = checks.map(({role,action,domain}) => ({role,action,domain}));
  const inventory = {status:"enumerated",evidenceRef:"fixture/role-map",bindings};
  const report = evaluateAuthorityCoverage(input(checks,inventory));
  assert.deepEqual(Object.values(domains(report)),Array(4).fill("CONFIRMED IN SCOPE"));
  assert.equal(report.migrationRetirement,"CONFIRMED IN SCOPE");

  const missing = evaluateAuthorityCoverage(input(checks.slice(0,3),inventory));
  assert.equal(domains(missing).recovery,"UNVERIFIED");
  assert.equal(missing.migrationRetirement,"UNVERIFIED");

  const missingCategory = evaluateAuthorityCoverage(input(checks.slice(0,3),{...inventory,bindings:bindings.slice(0,3)}));
  assert.equal(domains(missingCategory).recovery,"UNVERIFIED");
  assert.equal(missingCategory.migrationRetirement,"UNVERIFIED");

  const unclassified = {role:"unclassified-role",action:"other",expected:"deny",observed:"deny",evidenceRef:"fixture/other"};
  const incompleteMap = evaluateAuthorityCoverage(input([...checks,unclassified],{...inventory,bindings:[...bindings,unclassified]}));
  assert.equal(incompleteMap.migrationRetirement,"UNVERIFIED");
  assert.equal(evaluateAuthorityCoverage(input([...checks,{...unclassified,observed:"allow"}])).migrationRetirement,"NOT RETIRED");
});

test("rejects invalid domain names and contradictory classifications", () => {
  assert.throws(()=>evaluateAuthorityCoverage(input([{...scopedPayment,domain:"payments"}])), /authority domain/);
  const inventory = {status:"enumerated",evidenceRef:"fixture/role-map",bindings:[scopedPayment]};
  assert.throws(()=>evaluateAuthorityCoverage(input([{...scopedPayment,domain:"recovery"}],inventory)), /domain.*inventory/);
});

test("a verified payment scope does not confirm whole-migration retirement", () => {
  const {role,action,domain} = scopedPayment;
  const inventory = {status:"enumerated",evidenceRef:"fixture/payment-only",bindings:[{role,action,domain}]};
  const report = evaluateAuthorityCoverage(input([scopedPayment],inventory));
  assert.equal(report.schemaVersion,1);
  assert.equal(report.retirement,"CONFIRMED IN SCOPE");
  assert.equal(domains(report).payment,"CONFIRMED IN SCOPE");
  assert.equal(report.migrationRetirement,"UNVERIFIED");
});
