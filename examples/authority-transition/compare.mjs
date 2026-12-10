import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { Interface } from 'ethers';

const abi = new Interface([
  'event NormalPayment(address beforeAccount,address afterAccount,uint256 oldBefore,uint256 newDelta,uint256 deniedDelta,uint256 accountDelta,bool nonceStable,bool oldInstalled)',
  'event Omission(uint256 oldDelta,bool oldInstalled,bool newInstalled)',
]);
const required = ['sameAddress','oldWorkedBefore','newPaymentWorks','oldPaymentDenied','retainedOldPaysInControl'];
export function verdict(observed) {
  if (!required.every(k => typeof observed[k] === 'boolean')) return 'ERROR';
  return required.every(k => observed[k]) ? 'PASS' : 'FAIL';
}
const load = file => JSON.parse(readFileSync(file, 'utf8'));
const inspectCase = (report,id,status) => {
  const found = report.cases.filter(x => x.id===id);
  assert.equal(found.length, 1, id);
  assert.equal(found[0].status, status, id);
  assert.ok(found[0].observed, id);
  return found[0].observed;
};
const inspectTest = (suite, name) => {
  const result = suite[name+'()'];
  assert.equal(result?.status, 'Success', name);
  return result;
};
const event = (result, name) => {
  const entries = result.logs.filter(l => l.topics[0] === abi.getEvent(name).topicHash);
  assert.equal(entries.length, 1, name);
  return abi.decodeEventLog(name, entries[0].data, entries[0].topics);
};
function normalizeSafe(normal, omission) {
  assert.equal(normal.environment.safeVersion,'1.4.1');
  assert.equal(omission.environment.safeVersion,'1.4.1');
  assert.equal(normal.scenarioId,'safe-local');
  assert.equal(omission.scenarioId,'safe-local');
  assert.equal(normal.control,null);
  assert.equal(omission.control,'omit-retirement');
  assert.equal(normal.exitCode,0);
  assert.equal(omission.exitCode,1);
  const pre=inspectCase(normal,'CTRL-01','PASS');
  const next=inspectCase(normal,'MIG-01','PASS');
  const deny=inspectCase(normal,'MIG-02','PASS');
  const omitted=inspectCase(omission,'MIG-02','FAIL');
  // The existing Safe observer verified recovery and the payment on the original
  // account; its report includes the observed proxy address and payment effects.
  return {sameAddress: Boolean(next.recoveryHash) && next.account===deny.account && next.balanceBefore===next.balanceAfterRestore,
    oldWorkedBefore:pre.receiptStatus==='0x1',
    newPaymentWorks:next.receiptStatus==='0x1' && next.recipientDelta==='100',
    oldPaymentDenied:deny.oldOwnerStillListed===false && deny.rejection==='GS026' &&
      deny.receiptStatus==='0x0' && deny.accountDelta==='0' && deny.recipientDelta==='0' &&
      typeof deny.nonceBefore==='string' && deny.nonceBefore===deny.nonceAfter,
    retainedOldPaysInControl:omitted.oldOwnerStillListed===true && omitted.receiptStatus==='0x1' &&
      omitted.recipientDelta==='100' && omitted.accountDelta==='-100'};
}
function normalizeMsa(report) {
  const matches=Object.entries(report).filter(([name])=>name.endsWith(':MigrationKitLocalTest'));
  assert.equal(matches.length,1,'Foundry migration suite');
  const suite=matches[0][1].test_results;
  const observations=event(inspectTest(suite,'test_PaymentNormal'),'NormalPayment');
  const omission=event(inspectTest(suite,'test_PaymentOmitRemovalControl'),'Omission');
  inspectTest(suite,'test_AppSignaturePolicy');
  inspectTest(suite,'test_OldSignerCannotManageModulesAfterReplacement');
  return {sameAddress:observations.beforeAccount===observations.afterAccount,
    oldWorkedBefore:observations.oldBefore===100n,
    newPaymentWorks:observations.newDelta===100n,
    // The passing test verified the exact EntryPoint AA24 validation refusal.
    oldPaymentDenied:observations.deniedDelta===0n && observations.accountDelta===0n &&
      observations.nonceStable===true && observations.oldInstalled===false,
    retainedOldPaysInControl:omission.oldDelta===100n && omission.oldInstalled===true && omission.newInstalled===true};
}
function produce(name,payment,otherPaths) {
  const paymentVerdict=verdict(payment);
  const omissionVerdict=verdict({...payment, oldPaymentDenied: !payment.retainedOldPaysInControl});
  return {implementation:name, payment, paymentVerdict, omissionVerdict, otherPaths};
}

try {
  const [safeNormal,safeOmit,msa]=process.argv.slice(2);
  const results=[
    produce('Safe 1.4.1', normalizeSafe(load(safeNormal),load(safeOmit)),
      {appSignature:'NOT TESTED',moduleManagement:'NOT TESTED',secondRecovery:'NOT TESTED'}),
    produce('ERC-7579 MSAAdvanced 0.3.1 (upstream reference)', normalizeMsa(load(msa)),
      {appSignature:'PASS',moduleManagement:'PASS',secondRecovery:'NOT TESTED'}),
  ];
  assert.equal(verdict({sameAddress:true}), 'ERROR', 'missing evidence cannot pass');
  assert.equal(verdict(Object.fromEntries(required.map(k=>[k,k!=='oldPaymentDenied']))), 'FAIL');
  console.log(JSON.stringify({schemaVersion:1, results},null,2));
  if (!results.every(r=>r.paymentVerdict==='PASS' && r.omissionVerdict==='FAIL')) process.exitCode=1;
} catch(e) {
  console.error('Evidence error:', e.message);
  process.exitCode=2;
}
