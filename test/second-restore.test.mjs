import assert from "node:assert/strict";
import test from "node:test";
import {verifyLocalMigration} from "pq-wallet-migration-kit";
const byId = report => Object.fromEntries(report.cases.map(row=>[row.id,row]));

for (const adapter of ["reference","independent"]) {
  test("two clean synthetic restores preserve address and deny both retired signers: "+adapter, async()=>{
    const report=await verifyLocalMigration({adapter,secondRestore:true});
    assert.equal(report.exitCode,0,JSON.stringify(report.cases));
    const rows=byId(report);
    for (const id of ["MIG-01","MIG-02","MIG-03","MIG-04","RECOVERY-REENROLL"]) assert.equal(rows[id].status,"PASS",id);
    assert.equal(rows["MIG-03"].observed.account,rows["MIG-01"].observed.account);
    assert.equal(rows["MIG-03"].observed.generation,"2");
    assert.equal(rows["MIG-03"].observed.recipientDelta,"100");
    assert.equal(rows["MIG-03"].observed.backupChanged,true);
    assert.deepEqual(rows["MIG-04"].observed.probes.map(x=>x.receiptStatus),["0x0","0x0"]);
    assert.deepEqual(rows["RECOVERY-REENROLL"].observed.probes.map(x=>x.receiptStatus),["0x0","0x0","0x0","0x0"]);
    assert.equal(rows["APP-SIGN"].status,"NOT TESTED");
    assert.doesNotMatch(JSON.stringify(report), /PQKIT_SYNTHETIC_BACKUP_CANARY/);
  });
}
test("stale first backup is rejected at the second restore, not reported as a pass", async()=>{
  const report=await verifyLocalMigration({secondRestore:true,control:"stale-second-backup"});
  const rows=byId(report);
  assert.equal(report.exitCode,1);
  assert.equal(rows["MIG-01"].status,"PASS");
  assert.equal(rows["MIG-03"].status,"FAIL");
  assert.equal(rows["MIG-03"].observed.generation,"1");
  assert.equal(rows["MIG-03"].observed.receiptStatus,"0x0");
  assert.equal(rows["MIG-04"].status,"NOT TESTED");
  assert.equal(rows["RECOVERY-REENROLL"].status,"NOT TESTED");
});
test("second restore accepts only supported fixture and control combinations", async()=>{
  for (const config of [
    {secondRestore:"true"}, {control:"stale-second-backup"},
    {secondRestore:true,control:"reject-recovery"},
    {secondRestore:true,adapter:{id:"unverified"}},
  ]) await assert.rejects(verifyLocalMigration(config),TypeError);
});
