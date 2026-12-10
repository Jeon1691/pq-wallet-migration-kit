import { foundryTool } from "./local-tools.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withChain, submit, readReceipt, RpcError, type Block, type Rpc, type Receipt } from "./chain.js";
import { referenceAdapter } from "./adapters.js";
import { ADAPTER_CONTRACT_VERSION, type WalletAdapter } from "./adapter.js";
import { approval, balance, checkAddress, funding, FIXTURE_BALANCE, PAYMENT_AMOUNT, payment, selector, view, words } from "./fixture.js";

import { verifySecondRestore, SECOND_REQUIRED } from "./second-restore.js";
import { finishCases, mark, type Case } from "./verdict.js";

const latest = (rpc:Rpc) => rpc<Block>("eth_getBlockByNumber",["latest",false]);
const evidence = (r:Receipt) => ({receiptStatus:r.status,transactionHash:r.transactionHash,blockNumber:r.blockNumber,blockHash:r.blockHash});
const addr = (word:string) => "0x"+word.slice(-40).toLowerCase();
const root = fileURLToPath(new URL("../fixtures/reference/",import.meta.url));
const run = promisify(execFile);
const sha256 = (value: Buffer) => createHash("sha256").update(value).digest("hex");
const manifestPath = fileURLToPath(new URL("../docs/reference-fixture.sha256",import.meta.url));
const pinnedFiles = ["src/Recovery.sol","test/Recovery.t.sol","foundry.toml"] as const;
export type Control = "omit-retirement" | "reject-recovery" | "stale-second-backup" | null;
async function checkSubmission(rpc:Rpc, hash:string, expected: {from:string; to?:string; data?:string}) {
  const receipt=await readReceipt(rpc,hash);
  const t=await rpc<{from:string;to:string;input:string;blockHash:string;value:string}|null>("eth_getTransactionByHash",[hash]);
  if (t?.from.toLowerCase()!==expected.from.toLowerCase() || t.to.toLowerCase()!==expected.to?.toLowerCase()
    || t.input!==expected.data || t.blockHash!==receipt.blockHash || BigInt(t.value)!==0n) {
    throw new Error("Adapter transaction does not match scenario");
  }
  return receipt;
}
export async function verifyReference(control: Control, adapter: WalletAdapter=referenceAdapter, secondRestore = false) {
  const cases: Case[] = [];
  const environment = {
    chainId:31337, fork:"cancun", fixtureVersion:"reference-recovery-1",
    client:"unverified", forgeVersion:null as string|null, bytecodeSha256:null as string|null, sourceSha256:null as string|null, scope:"synthetic local fixture, not a PQ algorithm or EIP integration",
  };
  let stage = "local fixture setup";
  try {
    if (adapter.contractVersion !== ADAPTER_CONTRACT_VERSION) throw new Error("Unsupported adapter contract");
    await withChain(async (port,rpc,signal) => {
      environment.client = await rpc<string>("web3_clientVersion");
      const accounts = await rpc<string[]>("eth_accounts");
      const [deployer,old,device,helper,newKey,recipient,secondKey] = accounts;
      for (const a of [deployer,old,device,helper,newKey,recipient]) checkAddress(a);
      if (!deployer || !old || !device || !helper || !newKey || !recipient || new Set(accounts).size !== accounts.length) throw new Error("Fixture accounts unavailable");
      stage = "fixture identity and build";
      const manifest = await readFile(manifestPath,"utf8");
      for (const name of pinnedFiles) {
        const hash = sha256(await readFile(join(root,name)));
        if (!manifest.split("\n").includes(hash + "  fixtures/reference/" + name)) throw new Error("Fixture hash mismatch");
        if (name === "src/Recovery.sol") environment.sourceSha256 = hash;
      }
      const buildDir = await mkdtemp(join(tmpdir(),"pqkit-build-"));
      let bytecode: string;
      let notOwner: string;
      try {
        environment.forgeVersion = (await run(foundryTool("forge"),["--version"],{timeout:5000,signal})).stdout.split("\n")[0] ?? null;
        const out = join(buildDir,"out");
        await run(foundryTool("forge"),["build","--offline","--root",root,"--out",out,"--cache-path",join(buildDir,"cache")],{timeout:30000,signal});
        const artifact = JSON.parse(await readFile(join(out,"Recovery.sol/Recovery.json"),"utf8")) as {bytecode:{object:string}; abi:{type:string;name?:string;inputs?:unknown[]}[]};
        bytecode = artifact.bytecode.object;
        if (!/^0x(?:[0-9a-f]{2})+$/i.test(bytecode)) throw new Error("Fixture not compiled");
        if (!artifact.abi.some(x=>x.type==="error" && x.name==="NotOwner" && x.inputs?.length===0)) throw new Error("Fixture ABI mismatch");
        notOwner = selector("NotOwner()");
        environment.bytecodeSha256 = sha256(Buffer.from(bytecode.slice(2),"hex"));
      } finally { await rm(buildDir,{recursive:true,force:true}); }
      stage = "local fixture deployment";
      const setup = await submit(rpc,{from:deployer,data:bytecode+words(old,device,helper)});
      const account = setup.contractAddress;
      checkAddress(account);
      if (setup.status !== "0x1" || (await submit(rpc,{from:deployer,to:account,value:funding})).status !== "0x1") throw new Error("Fixture setup failed");
      if (secondRestore) checkAddress(secondKey);
      let firstBackup: Uint8Array | undefined;
      const payOld = payment(old,account,recipient);
      const snap = await rpc<string>("evm_snapshot");
      const before = await latest(rpc);
      const startPayee = await balance(rpc,recipient,before.number);
      stage = "CTRL-01 old-key baseline";
      const pre = await submit(rpc,payOld);
      const oldAllowed = pre.status === "0x1" && await balance(rpc,recipient,pre.blockNumber) === startPayee+PAYMENT_AMOUNT && await balance(rpc,account,pre.blockNumber) === FIXTURE_BALANCE-PAYMENT_AMOUNT;
      cases.push(mark("CTRL-01",oldAllowed?"PASS":"FAIL","Old approval is usable before retirement in an isolated snapshot",evidence(pre)));
      if (!oldAllowed || !await rpc<boolean>("evm_revert",[snap])) throw new Error("Baseline control unavailable");
      const baseline = await latest(rpc);
      stage = "MIG-01 restore";
      if (control !== "omit-retirement") {
        const approveSelector = selector("approve(address,uint64)");
        const expectedGeneration = control === "reject-recovery" ? "1" : "0";
        const backup = await adapter.exportBackup({account,device,helper});
        if (secondRestore) firstBackup = Uint8Array.from(backup);
        const hashes = await adapter.restore({backup,port,signal,successor:newKey,expectedGeneration});
        if (!Array.isArray(hashes) || hashes.length<1 || hashes.length>2 || new Set(hashes).size!==hashes.length) throw new Error("Invalid adapter receipt list");
        const approvals: Receipt[] = [];
        for (const [index,hash] of hashes.entries()) {
          const from = index === 0 ? device : helper;
          approvals.push(await checkSubmission(rpc,hash,approval(from,account,newKey,approveSelector,BigInt(expectedGeneration))));
        }
        const rejected = approvals.find(r=>r.status==="0x0");
        if (!rejected && (approvals.length!==2 || approvals.some(r=>r.status!=="0x1"))) throw new Error("Incomplete approval receipts");
        const restored = await latest(rpc);
        const codeBefore = await rpc<string>("eth_getCode",[account,baseline.number]);
        const accountCode = await rpc<string>("eth_getCode",[account,restored.number]);
        const owner = addr(await view(rpc,account,"owner()",restored.number));
        const generation = BigInt(await view(rpc,account,"generation()",restored.number));
        const retired = BigInt(await view(rpc,account,"retired(address)",restored.number,words(old))) === 1n;
        const beforeBalance = await balance(rpc,account,baseline.number);
        const afterBalance = await balance(rpc,account,restored.number);
        if (rejected) {
          cases.push(mark("MIG-01","FAIL","Recovery approval reverted on chain",{
            account, owner, generation:String(generation), oldRetired:retired, restoredBlock:restored.hash,
            balanceBefore:String(beforeBalance),balanceAfterRestore:String(afterBalance),...evidence(rejected),
          }));
          return;
        }
        const paymentBase = await rpc<string>("evm_snapshot");
        const freshHash = await adapter.submitPayment({account,signer:newKey,recipient,amount:String(PAYMENT_AMOUNT),port,signal});
        const fresh = await checkSubmission(rpc,freshHash,payment(newKey,account,recipient));
        const delta = await balance(rpc,recipient,fresh.blockNumber)-startPayee;
        const passed = owner === newKey.toLowerCase() && generation === 1n && retired && codeBefore !== "0x" && accountCode === codeBefore && beforeBalance === FIXTURE_BALANCE && beforeBalance === afterBalance && fresh.status === "0x1" && delta === PAYMENT_AMOUNT && await balance(rpc,account,fresh.blockNumber) === FIXTURE_BALANCE-PAYMENT_AMOUNT;
        cases.push(mark("MIG-01",passed?"PASS":"FAIL","Fresh process restores the same synthetic account then the new approver pays",{
          account, owner, generation:String(generation), oldRetired:retired, restoredBlock:restored.hash,
          balanceBefore:String(beforeBalance),balanceAfterRestore:String(afterBalance),recipientDelta:String(delta),...evidence(fresh),
        }));
        if (!await rpc<boolean>("evm_revert",[paymentBase])) throw new Error("Isolation snapshot unavailable");
      } else cases.push(mark("MIG-01","NOT TESTED","Intentional control omits retirement and recovery"));

      stage = "MIG-02 retired-key policy";
      const prior = await latest(rpc);
      let denial: string | null = null;
      try { await rpc<string>("eth_call",[payOld,prior.number]); }
      catch (error) {
        if (!(error instanceof RpcError) || typeof error.payload !== "string" || !/^0x[0-9a-fA-F]+$/.test(error.payload)) throw error;
        denial = error.payload;
      }
      const retired = BigInt(await view(rpc,account,"retired(address)",prior.number,words(old))) === 1n;
      const receipt = await submit(rpc,payOld);
      const recipientDelta = await balance(rpc,recipient,receipt.blockNumber) - await balance(rpc,recipient,prior.number);
      const accountDelta = await balance(rpc,account,receipt.blockNumber) - await balance(rpc,account,prior.number);
      const denied = denial === notOwner && retired && receipt.status === "0x0" && recipientDelta === 0n && accountDelta === 0n;
      cases.push(mark("MIG-02",denied?"PASS":"FAIL","Former signer must be rejected as non-owner; retirement flag is checked separately",{
        account, retired, policySelector:denial, recipientDelta:String(recipientDelta),accountDelta:String(accountDelta),...evidence(receipt),
      }));
      if (secondRestore && secondKey && firstBackup && denied && cases.some(x=>x.id==="MIG-01" && x.status==="PASS")) {
        stage = "MIG-03 second restore and retirement continuity";
        await verifySecondRestore({rpc,port,signal,account,recipient,device,helper,old,intermediate:newKey,successor:secondKey,firstBackup,
          stale:control==="stale-second-backup",adapter,cases,checkSubmission});
      }
    },secondRestore ? 7 : 6);
  } catch {
    cases.push(mark("HARNESS","ERROR","Could not obtain reliable evidence at stage: "+stage));
  }
  const exitCode=finishCases(cases,secondRestore ? SECOND_REQUIRED : []);
  return {schemaVersion:1 as const,scenarioId:"reference-local" as const,adapter:{id:adapter.id,contractVersion:adapter.contractVersion},control,...(secondRestore ? {secondRestore:true as const} : {}),environment,cases,exitCode};
}
