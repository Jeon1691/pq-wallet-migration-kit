import { foundryTool } from "./local-tools.js";
import { execFileSync } from "node:child_process";
import { Rpc, Tx, quantity } from "./chain.js";

export const CANARY = "PQKIT_SYNTHETIC_BACKUP_CANARY";
export const FIXTURE_BALANCE = 1000n;
export const PAYMENT_AMOUNT = 100n;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export function checkAddress(value: unknown): asserts value is string {
  if (typeof value !== "string" || !ADDRESS.test(value)) throw new Error("Invalid fixture address");
}
export function words(...values: (string|bigint)[]) {
  return values.map(v => typeof v === "bigint" ? v.toString(16).padStart(64,"0") : v.slice(2).padStart(64,"0")).join("");
}
export function selector(signature: string) {
  const value = execFileSync(foundryTool("cast"),["sig",signature],{encoding:"utf8",timeout:5000}).trim();
  if (!/^0x[0-9a-f]{8}$/.test(value)) throw new Error("Invalid fixture selector");
  return value;
}
export function approval(from: string, account: string, next: string, method: string, generation = 0n): Tx {
  return {from,to:account,data:method+words(next,generation)};
}
export function payment(from: string, account: string, recipient: string): Tx {
  return {from,to:account,data:selector("spend(address,uint256)")+words(recipient,PAYMENT_AMOUNT)};
}
export async function view(rpc: Rpc, account: string, method: string, block: string, tail = "") {
  return rpc<string>("eth_call",[{to:account,data:selector(method)+tail},block]);
}
export function balance(rpc: Rpc, account: string, block: string) {
  return rpc<string>("eth_getBalance",[account,block]).then(BigInt);
}
export const funding = quantity(FIXTURE_BALANCE);
export type Backup = {version: 1; marker: typeof CANARY; account: string; device: string; helper: string; approveSelector: string; generation?: "1"};
