import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { evaluateAuthorityCoverage } from "pq-wallet-migration-kit";

// Read only the five known local synthetic exports. These hashes pin input bytes,
// not origin or correctness. No test, wallet, chain or RPC is started here.
const archives = [
  ["comparison","574a49d1f11093fa28ce8e454463d47e1ceb4479647aa0adfbca4f7c0992b8b0"],
  ["msa","9acfe104cda53c56ecd424eba9aefed538cca3abcf67cb5b0a5e5b19e8eab471"],
  ["safe","953da6064c4584ee747761dcaa0d33a9d906c95ec1c2ab4260c32d8a604d0021"],
  ["ambire","63a1c8e535215fe3a5e82c3c3803f6ae3174c39aceb6382c0d4eba7821a73f3f"],
  ["alchemy","40e9e78f56ab5041a8d06574073cde970d9b29806dfd98f02d9914d5d0b50121"],
];
const paths = process.argv.slice(2);
assert.equal(paths.length,archives.length,"Pass the archived comparison, msa, safe, ambire, and alchemy JSON files");
const documents = Object.fromEntries(archives.map(([name,sha],i)=>{
  const bytes = readFileSync(paths[i]);
  assert.equal(createHash("sha256").update(bytes).digest("hex"),sha,name+" digest");
  return [name,JSON.parse(bytes)];
}));

function foundry(source,suite,test) {
  const id = test+"()";
  assert.equal(documents[source][suite]?.test_results?.[id]?.status,"Success",id);
  return source+"/"+suite+"/"+id;
}
function labeled(source,label) {
  assert.equal(documents[source].chainId,31337);
  const rows = documents[source].cases.filter(row=>row.label===label);
  assert.equal(rows.length,1,label);
  assert.equal(rows[0].status,"PASS",label);
  return source+"/"+label;
}
const observedDomains = new Map([
  ["payment","payment"],["userop-payment","payment"],["direct-payment","payment"],["runtime-payment","payment"],
  ["erc1271","app-signature"],
]);
function evaluate(implementation,role,action,evidenceRef,expected="deny",observed="deny") {
  const domain = observedDomains.get(action);
  return evaluateAuthorityCoverage({
    accountRef:implementation+"/synthetic-account",
    credentialRef:"former-signer",
    snapshotRef:evidenceRef,
    // Each row is scoped to its own archived observation; don't imply that
    // separate fixture runs shared a deployed account or canonical snapshot.
    checks:[{role,action,evidenceRef,expected,observed,...(domain === undefined ? {} : {domain})}],
    inventory:{status:"not-enumerated"},
  });
}
function group(implementation, observations) {
  return {implementation, untested:["second-recovery"], observations};
}
const safe = documents.comparison.results.find(x=>x.implementation==="Safe 1.4.1");
assert.equal(safe?.paymentVerdict,"PASS");
assert.equal(safe.payment.oldPaymentDenied,true);
const msaSuite="test/advanced/MigrationKitLocal.t.sol:MigrationKitLocalTest";
const alchemySuite="test/account/MigrationConformance.t.sol:MigrationConformanceTest";
const msa=(role,action,test)=>evaluate("msa-local",role,action,foundry("msa",msaSuite,test));
const alchemy=(role,action,test,expected,observed)=>evaluate("alchemy-local",role,action,foundry("alchemy",alchemySuite,test),expected,observed);

const configurations=[
  group("Safe 1.4.1",[
    evaluate("safe-local","former-owner-pair","payment","comparison/Safe 1.4.1/payment"),
    evaluate("safe-handler-local","former-owner-pair","erc1271",labeled("safe","ERC-1271: old pair valid before and rejected after; new pair valid")),
    evaluate("safe-handler-local","former-owner-pair","enable-module",labeled("safe","Enable-module action: old pair valid before and rejected after; new pair succeeds")),
  ]),
  group("ERC-7579 MSAAdvanced 0.3.1",[
    msa("former-validator","userop-payment","test_PaymentNormal"),
    msa("former-validator","erc1271","test_AppSignaturePolicy"),
    msa("former-validator","install-module","test_OldSignerCannotManageModulesAfterReplacement"),
  ]),
  group("Ambire v2 non-7702",[
    evaluate("ambire-local","former-privileged-role","direct-payment",labeled("ambire","Native executeBySender payment: former privileged sender rejected after rotation")),
    evaluate("ambire-local","former-privileged-role","erc1271",labeled("ambire","ERC-1271: old valid before and rejected after; new valid")),
    evaluate("ambire-local","former-privileged-role","privilege-management",labeled("ambire","Privilege administration: former privileged sender rejected after rotation")),
  ]),
  group("Alchemy Modular Account 2.0.1",[
    alchemy("removed-validation-role","userop-payment","test_userOpPaymentBeforeAndAfter"),
    alchemy("removed-validation-role","runtime-payment","test_runtimePaymentBeforeAndAfter"),
    alchemy("removed-validation-role","erc1271","test_appSignatureLifecycle"),
    alchemy("removed-validation-role","install-validation","test_managementLifecycle"),
    alchemy("retained-app-role","erc1271","test_separateAppRoleRemainsWhenExplicitlyRetained","allow","allow"),
  ]),
];
assert.equal(configurations.length,4);
const observations=configurations.flatMap(x=>x.observations);
assert.equal(observations.length,14);
assert.ok(observations.every(x=>x.coverage.inventoryCount===null && x.checks[0].verdict==="PASS"));
assert.equal(observations.filter(x=>x.retirement==="NOT RETIRED").length,1);
assert.equal(observations.filter(x=>x.retirement==="UNVERIFIED").length,13);
console.log(JSON.stringify({
  schemaVersion:1,
  scope:"Archived synthetic observations; no new chain run, inventory, or shared snapshot",
  artifacts:Object.fromEntries(archives),
  configurations,
},null,2));
