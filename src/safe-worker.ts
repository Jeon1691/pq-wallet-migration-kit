import { readWorkerInput } from "./worker-io.js";
import { ethers } from "ethers";
import { makeRpc, submit } from "./chain.js";
import { safeArtifact, safeExec, safeRead } from "./safe-common.js";

async function main() {
  const [, , rawPort, successor, old, payer, generation]=process.argv;
  if (!rawPort || !successor || !old || !payer || (generation!=="0" && generation!=="1") || ![successor,old,payer].every(address => ethers.isAddress(address))) throw new Error("Invalid local request");
  const data=await readWorkerInput() as {version:number;account:string;guardians:string[]; generation?:string; replaces?:string};
  if (data.version!==1 || !ethers.isAddress(data.account) || !Array.isArray(data.guardians) || data.guardians.length!==2) throw new Error("Invalid synthetic guardian backup");
  if (generation==="1" && (data.generation!=="1" || data.replaces!==old)) throw new Error("Wrong second backup");
  const signers=data.guardians.map(x=>new ethers.Wallet(x));
  const rpc=makeRpc(Number(rawPort));
  if (await rpc<string>("eth_chainId")!=="0x7a69") throw new Error("Wrong chain ID");
  const iface=new ethers.Interface((await safeArtifact("Safe")).abi);
  const [owners]=await safeRead(rpc,iface,data.account,"getOwners") as unknown as [string[]];
  const index=owners.findIndex(x=>x.toLowerCase()===old.toLowerCase());
  if (index<0) throw new Error("Old owner absent");
  const previous=index===0?"0x0000000000000000000000000000000000000001":owners[index-1];
  const payload=iface.encodeFunctionData("swapOwner",[previous,old,successor]);
  const tx=await safeExec(rpc,iface,data.account,payer,signers,{to:data.account,amount:0n,input:payload});
  const receipt=await submit(rpc,tx);
  process.stdout.write(JSON.stringify([receipt.transactionHash]));
}
try { await main(); }
catch { process.stderr.write("Safe recovery worker failed\n"); process.exitCode = 2; }
