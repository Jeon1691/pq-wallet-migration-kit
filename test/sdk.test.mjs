import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const name = "pq-wallet-migration-kit";

test("an external TypeScript consumer imports the SDK and agrees with the CLI", () => {
  const consumer = mkdtempSync(join(tmpdir(), "pqkit-sdk-consumer-"));
  try {
    mkdirSync(join(consumer, "node_modules"));
    symlinkSync(root, join(consumer, "node_modules", name), "dir");
    copyFileSync(join(root,"examples/sdk-consumer/run.mts"), join(consumer,"run.mts"));
    execFileSync(process.execPath, [join(root,"node_modules/typescript/bin/tsc"),
      "--strict", "--target", "ES2023", "--module", "NodeNext",
      "--types", "node", "--typeRoots", join(root,"node_modules/@types"), "run.mts",
    ], { cwd: consumer, encoding: "utf8", stdio: "pipe" });

    for (const [mode, code] of [["normal",0],["omit-retirement",1],["reject-recovery",1]]) {
      const sdk = spawnSync(process.execPath, ["run.mjs", mode],
        { cwd: consumer, encoding: "utf8", timeout: 45000 });
      assert.equal(sdk.status, code, sdk.stderr || sdk.stdout);
      const args = [join(root,"dist/cli.js"),"verify","--scenario","reference-local","--out",
        join(consumer,"reports"),"--adapter=independent",...(mode === "normal" ? [] : ["--control="+mode])];
      const cli = spawnSync(process.execPath,args,{cwd:consumer,encoding:"utf8",timeout:45000});
      assert.equal(cli.status, code, cli.stderr || cli.stdout);
      const dir = cli.stdout.match(/^REPORT_DIR=(.+)$/m)?.[1];
      assert.ok(dir);
      const expected = JSON.parse(readFileSync(join(dir,"report.json"),"utf8"));
      const actual = JSON.parse(sdk.stdout);
      assert.deepEqual(
        [actual.schemaVersion,actual.scenarioId,actual.adapter,actual.control,actual.exitCode],
        [expected.schemaVersion,expected.scenarioId,expected.adapter,expected.control,expected.exitCode],
      );
      assert.deepEqual(actual.cases.map(c=>[c.id,c.status,c.reason]),
        expected.cases.map(c=>[c.id,c.status,c.reason]));
      assert.equal(actual.environment.bytecodeSha256,expected.environment.bytecodeSha256);
      assert.doesNotMatch(sdk.stdout,/PQKIT_SYNTHETIC_BACKUP_CANARY/);
    }
  } finally {
    rmSync(consumer, { recursive: true, force: true });
  }
});

test("SDK rejects unsupported options and has no external RPC mode", async () => {
  const { verifyLocalMigration } = await import(name);
  for (const options of [
    {rpcUrl:"https://example.invalid"},
    {scenario:"mainnet"},
    {control:"unexpected"},
    {adapter:"unknown"},
    {adapter:{id:"incomplete"}},
    null,
  ]) await assert.rejects(verifyLocalMigration(options), TypeError);
});

test("missing local tooling returns ERROR instead of a successful verification", () => {
  const missing = mkdtempSync(join(tmpdir(), "pqkit-sdk-no-tools-"));
  try {
    const run = spawnSync(process.execPath, ["--input-type=module","-e",
      "import {verifyLocalMigration} from 'pq-wallet-migration-kit'; console.log(JSON.stringify(await verifyLocalMigration()));",
    ], {cwd:root,env:{...process.env,PQKIT_FOUNDRY_BIN:missing},encoding:"utf8",timeout:15000});
    assert.equal(run.status,0,run.stderr);
    const report = JSON.parse(run.stdout);
    assert.equal(report.exitCode,2);
    assert.equal(report.cases.find(c=>c.id==="HARNESS").status,"ERROR");
    assert.equal(report.cases.find(c=>c.id==="MIG-01").status,"NOT TESTED");
  } finally { rmSync(missing,{recursive:true,force:true}); }
});

test("a custom local adapter may supply evidence, not its own verdict", async () => {
  const { ADAPTER_CONTRACT_VERSION, verifyLocalMigration } = await import(name);
  let entered = false;
  const marker = "synthetic-private-adapter-diagnostic";
  const report = await verifyLocalMigration({adapter:{
    id:"consumer-test",
    contractVersion:ADAPTER_CONTRACT_VERSION,
    async exportBackup() { entered = true; throw new Error(marker); },
    async restore() { assert.fail("restore must not run without a backup"); },
    async submitPayment() { assert.fail("payment must not run without a restore"); },
  }});
  assert.equal(entered,true);
  assert.equal(report.adapter.id,"consumer-test");
  assert.equal(report.exitCode,2);
  assert.equal(report.cases.find(c=>c.id==="HARNESS").status,"ERROR");
  assert.equal(report.cases.find(c=>c.id==="MIG-01").status,"NOT TESTED");
  assert.ok(!JSON.stringify(report).includes(marker));
});
