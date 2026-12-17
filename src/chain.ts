import { pollUntil } from "./async-control.js";
import { foundryTool } from "./local-tools.js";
import { spawn } from "node:child_process";
import { once } from "node:events";

export class RpcError extends Error {
  constructor(readonly method: string, readonly payload: unknown) {
    super("Local RPC rejected " + method);
  }
}
export const quantity = (value: bigint) => "0x" + value.toString(16);
export type Tx = {from: string; to?: string; data?: string; value?: string};
export type Receipt = {transactionHash: string; blockNumber: string; blockHash: string; status: string; contractAddress: string | null};
export type Block = {number: string; hash: string};
export function makeRpc(port: number) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid local port");
  const url = "http://127.0.0.1:" + port;
  return async function rpc<T>(method: string, params: unknown[] = []): Promise<T> {
    const result = await fetch(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: {"content-type":"application/json"},
      body: JSON.stringify({jsonrpc:"2.0",id:1,method,params}),
    });
    if (!result.ok) throw new Error("Local RPC HTTP failure");
    const reply = await result.json() as {result?:T; error?:{data?:unknown}};
    if (reply.error) throw new RpcError(method, reply.error.data);
    if (reply.result === undefined) throw new Error("Missing local RPC result");
    return reply.result;
  };
}
export type Rpc = ReturnType<typeof makeRpc>;
export async function withChain<T>(run: (port: number, rpc: Rpc, signal: AbortSignal) => Promise<T>, accountCount: 0 | 6 | 7 = 6, chainId: 31337 | 31338 = 31337): Promise<T> {
  const child = spawn(foundryTool("anvil"), ["--host","127.0.0.1","--port","0","--chain-id",String(chainId),"--hardfork","cancun","--accounts",String(accountCount)], {stdio:["ignore","pipe","pipe"]});
  const cancellation = new AbortController();
  const cancel = () => { cancellation.abort(); child.kill(); };
  process.once("SIGINT",cancel);
  process.once("SIGTERM",cancel);
  const closed = once(child,"close");
  void closed.catch(() => {});
  child.stderr.resume();
  try {
    const port = await new Promise<number>((resolve,reject) => {
      const timer = setTimeout(() => reject(new Error("Local chain readiness timeout")),10000);
      child.once("error", err => { clearTimeout(timer); reject(err); });
      child.once("exit", () => { clearTimeout(timer); reject(new Error("Local chain exited")); });
      let buffer = "";
      child.stdout.setEncoding("utf8").on("data",(chunk: string) => {
        buffer = (buffer + chunk).slice(-8192);
        const match = /Listening on 127\.0\.0\.1:(\d+)/.exec(buffer);
        if (match?.[1]) { clearTimeout(timer); resolve(Number(match[1])); }
      });
    });
    const rpc = makeRpc(port);
    if (await rpc<string>("eth_chainId") !== quantity(BigInt(chainId))) throw new Error("Wrong chain ID");
    return await run(port,rpc,cancellation.signal);
  } finally {
    if (child.pid && child.exitCode === null) child.kill();
    const timer = setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); },2000);
    try { await closed; } finally {
      clearTimeout(timer);
      process.removeListener("SIGINT",cancel);
      process.removeListener("SIGTERM",cancel);
    }
  }
}
export const GAS_LIMIT = "0xf4240";
export async function submit(rpc: Rpc, tx: Tx): Promise<Receipt> {
  const hash = await rpc<string>("eth_sendTransaction", [{...tx, gas: GAS_LIMIT}]);
  return readReceipt(rpc,hash);
}
export async function readReceipt(rpc: Rpc, hash: string): Promise<Receipt> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error("Invalid transaction hash");
  const receipt = await pollUntil(() => rpc<Receipt | null>("eth_getTransactionReceipt", [hash]), 20, 50);
  if (!receipt) throw new Error("Missing transaction receipt");
  if (receipt.transactionHash !== hash) throw new Error("Receipt hash differs");
  const block = await rpc<Block>("eth_getBlockByNumber", [receipt.blockNumber, false]);
  if (block.hash !== receipt.blockHash || block.number !== receipt.blockNumber) throw new Error("Receipt block differs");
  return receipt;
}
