import { readFile } from "node:fs/promises";
import { makeRpc, submit } from "./chain.js";
import { approval, CANARY, checkAddress, type Backup } from "./fixture.js";

async function restore() {
  const [, , name, port, next, generation] = process.argv;
  checkAddress(next);
  if (!name || !port || (generation !== "0" && generation !== "1")) throw new Error("Fixture input missing");
  const b = JSON.parse(await readFile(name,"utf8")) as Backup;
  if ((b.generation !== undefined && (b.generation !== "1" || b.generation !== generation)) || b.version !== 1 || b.marker !== CANARY || !/^0x[0-9a-f]{8}$/.test(b.approveSelector)) throw new Error("Invalid synthetic backup");
  for (const a of [b.account,b.device,b.helper]) checkAddress(a);
  const rpc = makeRpc(Number(port));
  if (await rpc<string>("eth_chainId") !== "0x7a69") throw new Error("Wrong chain ID");
  const txHashes: string[] = [];
  for (const factor of [b.device,b.helper]) {
    const result = await submit(rpc,approval(factor,b.account,next,b.approveSelector, BigInt(generation)));
    txHashes.push(result.transactionHash);
    if (result.status !== "0x1") break;
  }
  process.stdout.write(JSON.stringify(txHashes));
}
restore().catch(() => { process.stderr.write("Synthetic recovery worker failed\n"); process.exitCode=2; });
