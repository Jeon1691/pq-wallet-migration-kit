#!/usr/bin/env node
import { access, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { Control } from "./core.js";
import { verifyLocalMigration, type LocalMigrationOptions } from "./sdk.js";
import { CANARY } from "./fixture.js";

const controls = new Map<string, Control>([
  ["--control=omit-retirement", "omit-retirement"],
  ["--control=reject-recovery", "reject-recovery"],
  ["--control=stale-second-backup", "stale-second-backup"],
]);
function validScenario(scenario: string | undefined): scenario is "reference-local" | "safe-local" {
  return scenario === "reference-local" || scenario === "safe-local";
}
function contradictoryFlags(scenario: string, secondRestore: boolean, omitSecondRotation: boolean, control: Control, seen: Set<string>) {
  if (secondRestore && control !== null && control !== "stale-second-backup") return true;
  if (!secondRestore && control === "stale-second-backup") return true;
  if (omitSecondRotation && (scenario !== "safe-local" || !secondRestore)) return true;
  return scenario === "safe-local" && (seen.has("--adapter") || control === "reject-recovery" || control === "stale-second-backup");
}
function parseArguments(argv: string[]) {
  const [cmd,s,scenario,o,dest,...flags] = argv;
  if (cmd !== "verify" || s !== "--scenario" || !validScenario(scenario) || o !== "--out" || !dest || /[\r\n]/.test(dest)) return null;
  let secondRestore = false;
  let omitSecondRotation = false;
  let control: Control = null;
  let adapter: LocalMigrationOptions["adapter"] = "reference";
  const seen = new Set<string>();
  for (const flag of flags) {
    const group = flag.split("=")[0] ?? "";
    if (seen.has(group)) return null;
    seen.add(group);
    const nextControl = controls.get(flag);
    if (nextControl !== undefined) { control = nextControl; continue; }
    switch (flag) {
      case "--control=omit-second-rotation": omitSecondRotation = true; break;
      case "--second-restore": secondRestore = true; break;
      case "--adapter=reference": adapter = "reference"; break;
      case "--adapter=independent": adapter = "independent"; break;
      default: return null;
    }
  }
  if (contradictoryFlags(scenario, secondRestore, omitSecondRotation, control, seen)) return null;
  return {scenario, dest, secondRestore, omitSecondRotation, control, adapter};
}
async function main() {
  const args = parseArguments(process.argv.slice(2));
  if (!args) {
    console.error("Usage: pq-migrate verify --scenario reference-local|safe-local --out <dir> [--adapter=reference|--adapter=independent] [--second-restore] [--control=omit-retirement|--control=reject-recovery|--control=stale-second-backup|--control=omit-second-rotation]");
    process.exitCode=2;
    return;
  }
  const {scenario, dest, secondRestore, omitSecondRotation, control, adapter} = args;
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
