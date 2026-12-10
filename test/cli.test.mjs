import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";

for (const control of [false, true]) {
  test(control ? "retirement omission makes the old-key check fail" : "fresh restore and retired-key denial agree with chain state", () => {
    const dir = mkdtempSync(join(tmpdir(), "pqkit-test-"));
    try {
      const result = spawnSync(process.execPath, ["dist/cli.js", "verify", "--scenario", "reference-local", "--out", dir, ...(control ? ["--control=omit-retirement"] : [])], {encoding:"utf8", timeout:45000});
      assert.equal(result.status, control ? 1 : 0, result.stderr || result.stdout);
      const runDir = published(result, dir);
      const report = JSON.parse(readFileSync(join(runDir,"report.json"),"utf8"));
      assert.equal(report.schemaVersion, 1);
      assert.equal(report.environment.chainId, 31337);
      const cases = Object.fromEntries(report.cases.map(x => [x.id,x]));
      assert.equal(cases["CTRL-01"].status,"PASS");
      assert.equal(cases["MIG-01"].status,control ? "NOT TESTED" : "PASS");
      assert.equal(cases["MIG-02"].status,control ? "FAIL" : "PASS");
      assert.equal(cases["MIG-02"].observed.receiptStatus,control ? "0x1" : "0x0");
      assert.equal(cases["APP-SIGN"].status,"NOT TESTED");
      const files = readFileSync(join(runDir,"report.json"),"utf8") + readFileSync(join(runDir,"report.md"),"utf8");
      assert.doesNotMatch(files,/PQKIT_SYNTHETIC_BACKUP_CANARY/);
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });
}

function published(result, root) {
  const resultLine = result.stdout.match(/^REPORT_DIR=(.+)$/m);
  assert.ok(resultLine, result.stderr);
  const path = resultLine[1];
  assert.ok(path.startsWith(root + "/run-"), path);
  assert.ok(readdirSync(path).includes("report.json"));
  assert.ok(readdirSync(path).includes("report.md"));
  return path;
}
test("a confirmed recovery rejection is FAIL, not a harness error", () => {
  const dir = mkdtempSync(join(tmpdir(), "pqkit-review-"));
  try {
    const result = spawnSync(process.execPath, ["dist/cli.js","verify","--scenario","reference-local","--out",dir,"--control=reject-recovery"], {encoding:"utf8",timeout:45000});
    assert.equal(result.status,1,result.stderr || result.stdout);
    const report = JSON.parse(readFileSync(join(published(result,dir),"report.json"),"utf8"));
    const cases = Object.fromEntries(report.cases.map(x=>[x.id,x]));
    assert.equal(cases["MIG-01"].status,"FAIL");
    assert.equal(cases["MIG-01"].observed.receiptStatus,"0x0");
    assert.equal(cases["MIG-02"].status,"NOT TESTED");
    assert.equal(cases.HARNESS,undefined);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test("reused root preserves prior pass without advertising it as the new run", () => {
  const dir = mkdtempSync(join(tmpdir(), "pqkit-review-"));
  try {
    const args = ["dist/cli.js","verify","--scenario","reference-local","--out",dir];
    const first = spawnSync(process.execPath,args,{encoding:"utf8",timeout:45000});
    assert.equal(first.status,0,first.stderr);
    const before = published(first,dir);
    const second = spawnSync(process.execPath,args,{encoding:"utf8",timeout:45000,env:{...process.env,PQKIT_FOUNDRY_BIN:dir}});
    assert.equal(second.status,2);
    const after = published(second,dir);
    assert.notEqual(after,before);
    const report = JSON.parse(readFileSync(join(after,"report.json"),"utf8"));
    assert.equal(report.exitCode,2);
    assert.equal(report.cases.find(x=>x.id==="MIG-01").status,"NOT TESTED");
    assert.match(readFileSync(join(after,"report.md"),"utf8"),/exit code: 2/i);
    assert.equal(JSON.parse(readFileSync(join(before,"report.json"),"utf8")).exitCode,0);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("a separately implemented adapter produces the same verdicts", () => {
  const dir = mkdtempSync(join(tmpdir(), "pqkit-adapter-"));
  try {
    const args = ["dist/cli.js","verify","--scenario","reference-local","--out",dir];
    function run(adapter, control) {
      const result = spawnSync(process.execPath,[...args,"--adapter="+adapter,...(control ? ["--control="+control] : [])],{encoding:"utf8",timeout:45000});
      const code = control ? 1 : 0;
      assert.equal(result.status,code,result.stderr || result.stdout);
      const report = JSON.parse(readFileSync(join(published(result,dir),"report.json"),"utf8"));
      assert.equal(report.adapter.id,adapter);
      assert.equal(report.adapter.contractVersion,1);
      return report;
    }
    const a = run("reference");
    const b = run("independent");
    const c = run("independent","omit-retirement");
    const d = run("independent","reject-recovery");
    const statuses = r => r.cases.map(x=>[x.id,x.status]);
    assert.deepEqual(statuses(a),statuses(b));
    assert.equal(a.environment.bytecodeSha256,b.environment.bytecodeSha256);
    for (const id of ["MIG-01","MIG-02"]) {
      assert.equal(a.cases.find(x=>x.id===id).observed.recipientDelta,b.cases.find(x=>x.id===id).observed.recipientDelta);
    }
    assert.equal(c.cases.find(x=>x.id==="MIG-02").status,"FAIL");
    assert.equal(d.cases.find(x=>x.id==="MIG-01").status,"FAIL");
    assert.equal(d.cases.find(x=>x.id==="MIG-02").status,"NOT TESTED");
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("adapter claims alone cannot produce a payment PASS", async () => {
  const {verifyReference} = await import("../dist/core.js");
  const {referenceAdapter} = await import("../dist/adapters.js");
  const adapter = {
    ...referenceAdapter,
    id:"fixture-no-payment",
    async submitPayment() { return "not-a-transaction"; },
  };
  const result = await verifyReference(null,adapter);
  assert.equal(result.exitCode,2);
  assert.equal(result.cases.find(x=>x.id==="MIG-01").status,"NOT TESTED");
  assert.equal(result.cases.find(x=>x.id==="HARNESS").status,"ERROR");
});

test("the upstream Safe fixture restores with two backup owners and retires the old approval", () => {
  const dir=mkdtempSync(join(tmpdir(),"pqkit-safe-"));
  try {
    for (const omit of [false,true]) {
      const result=spawnSync(process.execPath,["dist/cli.js","verify","--scenario","safe-local","--out",dir,...(omit?["--control=omit-retirement"]:[])],{encoding:"utf8",timeout:45000});
      assert.equal(result.status,omit?1:0,result.stderr||result.stdout);
      const report=JSON.parse(readFileSync(join(published(result,dir),"report.json"),"utf8"));
      assert.equal(report.environment.safeVersion,"1.4.1");
      const cases=Object.fromEntries(report.cases.map(x=>[x.id,x]));
      assert.equal(cases["CTRL-01"].status,"PASS");
      assert.equal(cases["MIG-01"].status,omit?"NOT TESTED":"PASS");
      assert.equal(cases["MIG-02"].status,omit?"FAIL":"PASS");
      assert.equal(cases["MIG-02"].observed.receiptStatus,omit?"0x1":"0x0");
      if(!omit) assert.equal(cases["MIG-02"].observed.rejection,"GS026");
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
