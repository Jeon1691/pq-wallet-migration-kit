import { ethers } from "ethers";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type Rpc, type Tx } from "./chain.js";

const artifacts = {
  Safe:"c36a5e99bc3f25c2d75ac5f7920b679200b3ce617c0d26e674b1321dbc6b0bdf",
  SafeProxy:"b05eaeaf7278097e52a9e9b38410de2a812c23fa3622373473e73eaa19646ecd",
} as const;
export async function safeArtifact(name:keyof typeof artifacts) {
  const data=await readFile(new URL("../fixtures/safe/vendor/"+name+".json",import.meta.url));
  const digest=createHash("sha256").update(data).digest("hex");
  if (digest!==artifacts[name]) throw new Error("Unexpected Safe artifact");
  const artifact=JSON.parse(data.toString("utf8")) as {abi:ethers.InterfaceAbi;bytecode:string};
  return {...artifact,digest};
}
export async function safeRead(rpc:Rpc, iface:ethers.Interface, safe:string, name:string, args:unknown[]=[], block="latest") {
  const data=await rpc<string>("eth_call",[{to:safe,data:iface.encodeFunctionData(name,args)},block]);
  return iface.decodeFunctionResult(name,data);
}
export async function safeExec(rpc:Rpc, iface:ethers.Interface, safe:string, payer:string,
  signers:readonly ethers.Wallet[], {to, amount, input = "0x"}: {to:string;amount:bigint;input?:string}):Promise<Tx> {
  // Zero gas/refund fields: the relayer pays the synthetic network fee.
  const args=[to,amount,input,0,0,0,0,ethers.ZeroAddress,ethers.ZeroAddress];
  const [nonce]=await safeRead(rpc,iface,safe,"nonce");
  const [digest]=await safeRead(rpc,iface,safe,"getTransactionHash",[...args,nonce]);
  const ordered=[...signers].sort((a,b)=>a.address.toLowerCase()<b.address.toLowerCase()?-1:1);
  const signatures=ethers.concat(ordered.map(x=>x.signingKey.sign(digest).serialized));
  return {from:payer,to:safe,data:iface.encodeFunctionData("execTransaction",[...args,signatures])};
}
