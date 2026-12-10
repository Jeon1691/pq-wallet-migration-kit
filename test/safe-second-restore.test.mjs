import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

for (const omit of [false,true]) {
  test(omit?"Safe detects an omitted second owner swap":"Safe rotates twice and rejects both prior owner pairs",()=>{
    const dir=mkdtempSync(join(tmpdir(),"pqkit-safe-second-"));
    try {
      const run=spawnSync(process.execPath,["dist/cli.js","verify","--scenario","safe-local","--out",dir,
        "--second-restore",...(omit?["--control=omit-second-rotation"]:[])],{encoding:"utf8",timeout:45000});
      assert.equal(run.status,omit?1:0,run.stderr||run.stdout);
      const out=run.stdout.match(/^REPORT_DIR=(.+)$/m)?.[1];
      assert.ok(out,run.stdout);
      const report=JSON.parse(readFileSync(join(out,"report.json"),"utf8"));
      assert.equal(report.environment.safeVersion,"1.4.1");
      assert.equal(report.secondRestore,true);
      const c=Object.fromEntries(report.cases.map(row=>[row.id,row]));
      assert.equal(c["MIG-01"].status,"PASS");
      assert.equal(c["MIG-02"].status,"PASS");
      assert.equal(c["MIG-03"].status,omit?"NOT TESTED":"PASS");
      assert.equal(c["MIG-04"].status,omit?"FAIL":"PASS");
      const probes=c["MIG-04"].observed.probes;
      assert.equal(probes.length,2);
      assert.deepEqual(probes.map(x=>x.receiptStatus),omit?["0x0","0x1"]:["0x0","0x0"]);
      assert.equal(probes[0].rejection,"GS026");
      assert.equal(probes[1].recipientDelta,omit?"100":"0");
      assert.equal(c["RECOVERY-REENROLL"].status,"NOT TESTED");
      if (!omit) {
        assert.equal(c["MIG-03"].observed.account,c["MIG-01"].observed.account);
        assert.equal(c["MIG-03"].observed.threshold,"2");
        assert.equal(c["MIG-03"].observed.ownerCount,3);
        assert.equal(c["MIG-03"].observed.recipientDelta,"100");
      }
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });
}
