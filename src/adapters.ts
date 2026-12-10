import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeRpc, submit } from "./chain.js";
import { CANARY, payment, PAYMENT_AMOUNT, selector } from "./fixture.js";
import { ADAPTER_CONTRACT_VERSION, type WalletAdapter } from "./adapter.js";

const exec = promisify(execFile);
const pack = (value: unknown) => Buffer.from(JSON.stringify(value),"utf8");
async function isolated(worker: URL, input: Uint8Array, args: string[], signal: AbortSignal): Promise<unknown> {
  const cwd = await mkdtemp(join(tmpdir(),"pqkit-adapter-"));
  try {
    const file = join(cwd,"request.bin");
    await writeFile(file,input,{mode:0o600,flag:"wx"});
    const {stdout} = await exec(process.execPath,[fileURLToPath(worker),file,...args],{
      cwd, env:{HOME:cwd,TMPDIR:cwd}, timeout:15000, signal, maxBuffer:65536,
    });
    return JSON.parse(stdout) as unknown;
  } finally { await rm(cwd,{recursive:true,force:true}); }
}
function hashes(value: unknown): readonly string[] {
  if (!Array.isArray(value) || !value.every(v=>typeof v==="string")) throw new Error("Invalid adapter output");
  return value;
}
export const referenceAdapter: WalletAdapter = {
  id:"reference", contractVersion:ADAPTER_CONTRACT_VERSION,
  async exportBackup(setup) {
    return pack({version:1,marker:CANARY,...setup,approveSelector:selector("approve(address,uint64)")});
  },
  async restore(req) {
    return hashes(await isolated(new URL("./restore-worker.js",import.meta.url),req.backup,[
      String(req.port),req.successor,req.expectedGeneration,
    ],req.signal));
  },
  async submitPayment(req) {
    if (BigInt(req.amount)!==PAYMENT_AMOUNT) throw new Error("Unsupported reference amount");
    const rpc=makeRpc(req.port);
    if (await rpc<string>("eth_chainId")!=="0x7a69") throw new Error("Wrong chain ID");
    return (await submit(rpc,payment(req.signer,req.account,req.recipient))).transactionHash;
  },
};

const example = new URL("../examples/independent-wallet/worker.mjs",import.meta.url);
export const independentAdapter: WalletAdapter = {
  id:"independent", contractVersion:ADAPTER_CONTRACT_VERSION,
  async exportBackup(setup) {
    return pack({format:"independent-local-v1",contract:setup.account,approvers:[setup.device,setup.helper],generation:setup.generation});
  },
  async restore(req) {
    return hashes(await isolated(example,req.backup,[
      "restore",String(req.port),req.successor,req.expectedGeneration,
    ],req.signal));
  },
  async submitPayment(req) {
    const result=await isolated(example,pack({account:req.account,signer:req.signer,recipient:req.recipient,amount:req.amount}),[
      "pay",String(req.port),
    ],req.signal);
    if (typeof result!=="string") throw new Error("Invalid adapter hash");
    return result;
  },
};
