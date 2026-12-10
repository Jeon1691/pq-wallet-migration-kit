// Standalone synthetic example. No Kit core, ABI helper, or RPC imports.
const prefix = /^0x[0-9a-fA-F]{40}$/;
const wordAddress = (value) => {
  if (typeof value!=="string" || !prefix.test(value)) throw new Error("Invalid address");
  return value.slice(2).toLowerCase().padStart(64,"0");
};
const wordNumber = (value) => {
  if (typeof value!=="string" || !/^(0|[1-9]\d{0,77})$/.test(value)) throw new Error("Invalid quantity");
  const hex=BigInt(value).toString(16);
  if (hex.length>64) throw new Error("Quantity out of range");
  return hex.padStart(64,"0");
};
async function main() {
  const [, , mode, rawPort, successor, generation] = process.argv;
  const port=Number(rawPort);
  if (!Number.isInteger(port) || port<1 || port>65535) throw new Error("Invalid local port");
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.byteLength;
    if (size > 65_536) throw new Error("Synthetic worker input too large");
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  let id=0;
  async function rpc(method, params=[]) {
    const requestId=++id;
    const res=await fetch("http://127.0.0.1:"+port,{
      method:"POST", headers:{"content-type":"application/json"}, redirect:"error",
      signal:AbortSignal.timeout(4000),
      body:JSON.stringify({jsonrpc:"2.0",id:requestId,method,params}),
    });
    if (!res.ok) throw new Error("Local RPC HTTP error");
    const msg=await res.json();
    if (msg.id!==requestId || msg.error || !Object.hasOwn(msg,"result")) throw new Error("Local RPC error");
    return msg.result;
  }
  if (await rpc("eth_chainId")!=="0x7a69") throw new Error("Wrong chain");
  async function send(from,to,data) {
    wordAddress(from);wordAddress(to);
    const hash=await rpc("eth_sendTransaction",[{from,to,data,gas:"0xf4240"}]);
    if (typeof hash!=="string" || !/^0x[a-f0-9]{64}$/i.test(hash)) throw new Error("Invalid hash");
    // Keep this example independent of SDK helpers and check only one receipt at a time.
    async function waitForReceipt(remaining) {
      const receipt = await rpc("eth_getTransactionReceipt", [hash]);
      if (receipt) return { hash, reverted: receipt.status === "0x0" };
      if (remaining === 1) throw new Error("Receipt missing");
      await new Promise(resolve => setTimeout(resolve, 50));
      return waitForReceipt(remaining - 1);
    }
    return waitForReceipt(30);
  }
  if (mode==="restore") {
    if ((input.generation!==undefined && (input.generation!=="1" || input.generation!==generation)) || input.format!=="independent-local-v1" || !Array.isArray(input.approvers) || input.approvers.length!==2 || !["0","1"].includes(generation)) throw new Error("Invalid synthetic backup");
    // approve(address,uint64) of the shared fixture contract.
    const calldata="0x1086a9aa"+wordAddress(successor)+wordNumber(generation);
    const hashes=[];
    for (const from of input.approvers) {
      const tx=await send(from,input.contract,calldata);
      hashes.push(tx.hash);
      if (tx.reverted) break;
    }
    return hashes;
  }
  if (mode==="pay") {
    // spend(address,uint256) of the shared fixture contract.
    return (await send(input.signer,input.account,"0xaf7d6ca3"+wordAddress(input.recipient)+wordNumber(input.amount))).hash;
  }
  throw new Error("Unsupported mode");
}
try { process.stdout.write(JSON.stringify(await main())); }
catch { process.stderr.write("Independent synthetic adapter failed\n"); process.exitCode=2; }
