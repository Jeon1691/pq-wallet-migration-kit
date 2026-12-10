#!/usr/bin/env node
import { access, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { Control } from "./core.js";
import { verifyLocalMigration, type LocalMigrationOptions } from "./sdk.js";
import { CANARY } from "./fixture.js";

async function main() {
  const [cmd,s,scenario,o,dest,...flags] = process.argv.slice(2);
  let secondRestore = false;
  let omitSecondRotation = false;
  let control: Control = null;
  let adapter: LocalMigrationOptions["adapter"] = "reference";
  const seen = new Set<string>();
  let bad = false;
  for (const flag of flags) {
    const group = flag.split("=")[0] ?? "";
    if (seen.has(group)) bad=true;
    seen.add(group);
    if (flag === "--control=omit-retirement") control="omit-retirement";
    else if (flag === "--control=reject-recovery") control="reject-recovery";
    else if (flag === "--control=stale-second-backup") control="stale-second-backup";
    else if (flag === "--control=omit-second-rotation") omitSecondRotation=true;
    else if (flag === "--second-restore") secondRestore=true;
    else if (flag === "--adapter=reference") adapter="reference";
    else if (flag === "--adapter=independent") adapter="independent";
    else bad=true;
  }
  if (cmd !== "verify" || s !== "--scenario" || (scenario !== "reference-local" && scenario !== "safe-local") || o !== "--out" || !dest || /[\r\n]/.test(dest) || bad ||
      (secondRestore && control !== null && control !== "stale-second-backup") ||
      (!secondRestore && control === "stale-second-backup") ||
      (omitSecondRotation && (scenario !== "safe-local" || !secondRestore)) ||
      (scenario === "safe-local" && (seen.has("--adapter") || control === "reject-recovery" || control === "stale-second-backup"))) {
    console.error("Usage: pq-migrate verify --scenario reference-local|safe-local --out <dir> [--adapter=reference|--adapter=independent] [--second-restore] [--control=omit-retirement|--control=reject-recovery|--control=stale-second-backup|--control=omit-second-rotation]");
    process.exitCode=2;
    return;
  }
  // The portable archive ships the local reference fixture only.
  if (scenario === "safe-local") {
    try { await access(new URL("./safe-scenario.js",import.meta.url)); }
    catch { console.error("safe-local requires the source workspace and its separately provisioned Safe fixture"); process.exitCode=2; return; }
  }
  const root = resolve(dest);
  await mkdir(root,{recursive:true});
  const staging = await mkdtemp(join(root,".staged-"));
  const published = join(root,"run-"+basename(staging).slice(".staged-".length));
  try {
    const result = scenario === "safe-local" ? await (await import("./safe-scenario.js")).verifySafe(control,secondRestore,omitSecondRotation) : await verifyLocalMigration({control: control ?? undefined, adapter, secondRestore});
    const json = JSON.stringify(result,null,2)+"\n";
    const md = ["# Local Migration Kit result","","Synthetic fixture; not a PQ primitive or Hegotá test.",
      "", "Adapter: "+result.adapter.id+" / contract v"+result.adapter.contractVersion, "Control: "+(result.control ?? "none"), "Exit code: "+result.exitCode,
      "Chain ID / Fork: "+result.environment.chainId+" / "+result.environment.fork,
      "Fixture SHA-256: "+(result.environment.bytecodeSha256 ?? "not available"),
      "", "| Check | Verdict | Reason |", "| --- | --- | --- |",
      ...result.cases.map(x=>"| "+x.id+" | "+x.status+" | "+x.reason+" |"), ""].join("\n");
    if ([json,md].some(x=>x.includes(CANARY))) throw new Error("Unexpected backup marker in report");
    await Promise.all([
      writeFile(join(staging,"report.json"),json,{mode:0o600,flag:"wx"}),
      writeFile(join(staging,"report.md"),md,{mode:0o600,flag:"wx"}),
    ]);
    await rename(staging,published);
    console.log(result.cases.map(x=>x.id+": "+x.status).join("\n"));
    console.log("REPORT_DIR="+published);
    process.exitCode=result.exitCode;
  } finally { await rm(staging,{recursive:true,force:true}); }
}
try { await main(); }
catch { console.error("Migration Kit could not produce a report"); process.exitCode = 2; }
