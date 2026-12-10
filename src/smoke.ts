import assert from "node:assert/strict";
import { withChain } from "./chain.js";

await withChain(async (_port, rpc) => {
  assert.equal(await rpc<string>("eth_chainId"), "0x7a69");
  console.log("Local RPC smoke OK: chain ID 31337");
}, 0);
