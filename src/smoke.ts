import { foundryTool } from "./local-tools.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

const anvil = spawn(foundryTool("anvil"), [
  "--host", "127.0.0.1", "--port", "0", "--chain-id", "31337",
  "--hardfork", "cancun", "--accounts", "0",
], { stdio: ["ignore", "pipe", "pipe"] });
const closed = once(anvil, "close");
void closed.catch(() => {});
const port = new Promise<number>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Anvil did not become ready")), 10_000);
  anvil.once("error", (error) => { clearTimeout(timer); reject(error); });
  anvil.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Anvil exited: ${code}`)); });
  let output = "";
  anvil.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    output = (output + chunk).slice(-4096);
    const match = /Listening on 127\.0\.0\.1:(\d+)/.exec(output);
    if (match?.[1]) { clearTimeout(timer); resolve(Number(match[1])); }
  });
  anvil.stderr!.resume();
});

try {
  const endpoint = `http://127.0.0.1:${await port}`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(5000),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
  });
  assert.equal(response.ok, true);
  const body = await response.json() as { result?: string };
  assert.equal(body.result, "0x7a69");
  console.log("Local RPC smoke OK: chain ID 31337");
} finally {
  if (anvil.pid && anvil.exitCode === null) anvil.kill();
  await closed;
}
