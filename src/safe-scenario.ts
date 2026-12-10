import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ethers } from "ethers";
import { readReceipt, RpcError, submit, withChain, type Receipt, type Rpc, type Block } from "./chain.js";
import { balance, FIXTURE_BALANCE, PAYMENT_AMOUNT, funding, checkAddress } from "./fixture.js";
import { type WalletAdapter } from "./adapter.js";
import { safeArtifact, safeExec, safeRead } from "./safe-common.js";
import { type Control } from "./core.js";
import { finishCases, mark, type Case } from "./verdict.js";

const run=promisify(execFile);
const latest=(rpc:Rpc)=>rpc<Block>("eth_getBlockByNumber",["latest",false]);
const evidence=(r:Receipt)=>({receiptStatus:r.status,transactionHash:r.transactionHash,blockHash:r.blockHash});
async function deploy(rpc:Rpc,payer:string,data:string) {
  const receipt=await readReceipt(rpc,await rpc<string>("eth_sendTransaction",[{from:payer,data,gas:"0x989680"}]));
  checkAddress(receipt.contractAddress);
  if(receipt.status!=="0x1") throw new Error("Safe deployment failed");
  return receipt.contractAddress;
}

export async function verifySafe(control:Control, secondRestore = false, omitSecondRotation = false) {
  const cases:Case[]=[];
  const environment={chainId:31337,fork:"cancun",fixtureVersion:"safe-local-1",safeVersion:null as string|null,
    client:"unverified",bytecodeSha256:null as string|null, proxyArtifactSha256:null as string|null,
    scope:"upstream Safe smart account, synthetic signers; not Safe UI, PQ crypto or Hegotá"};
  let stage="Safe fixture identity";
  try {
    if (control==="reject-recovery" || control==="stale-second-backup" || (secondRestore && control!==null) || (omitSecondRotation && !secondRestore)) throw new Error("Unsupported Safe control");
    const [impl,proxy]=await Promise.all([safeArtifact("Safe"),safeArtifact("SafeProxy")]);
    environment.bytecodeSha256=createHash("sha256").update(Buffer.from(impl.bytecode.slice(2),"hex")).digest("hex");
    environment.proxyArtifactSha256=proxy.digest;
    const iface=new ethers.Interface(impl.abi);
    await withChain(async (port,rpc,signal)=>{
      environment.client=await rpc<string>("web3_clientVersion");
      const [payer,recipient]=await rpc<string[]>("eth_accounts");
      checkAddress(payer); checkAddress(recipient);
      const [old,g1,g2,fresh]=[new ethers.Wallet(ethers.hexlify(ethers.randomBytes(32))),new ethers.Wallet(ethers.hexlify(ethers.randomBytes(32))),new ethers.Wallet(ethers.hexlify(ethers.randomBytes(32))),new ethers.Wallet(ethers.hexlify(ethers.randomBytes(32)))];
      const next=secondRestore ? new ethers.Wallet(ethers.hexlify(ethers.randomBytes(32))) : null;
      stage="Safe deployment";
      const implAddress=await deploy(rpc,payer,impl.bytecode);
      const encoded=ethers.AbiCoder.defaultAbiCoder().encode(["address"],[implAddress]);
      const safe=await deploy(rpc,payer,proxy.bytecode+encoded.slice(2));
      const set=await submit(rpc,{from:payer,to:safe,data:iface.encodeFunctionData("setup",[
        [old.address,g1.address,g2.address],2,ethers.ZeroAddress,"0x",ethers.ZeroAddress,ethers.ZeroAddress,0,ethers.ZeroAddress,
      ])});
      if (set.status!=="0x1" || (await submit(rpc,{from:payer,to:safe,value:funding})).status!=="0x1") throw new Error("Safe setup failed");
      const [version]=await safeRead(rpc,iface,safe,"VERSION");
      if (version!=="1.4.1") throw new Error("Unexpected Safe runtime version");
      environment.safeVersion=version;
      const owner=(who:string,block:string)=>safeRead(rpc,iface,safe,"isOwner",[who],block).then(x=>x[0]===true);
      const send=(signer:ethers.Wallet,to:string,value:bigint)=>safeExec(rpc,iface,safe,payer,[signer,g1],to,value);
      const adapter:WalletAdapter={
        id:"safe-upstream",contractVersion:1,
        async exportBackup(setup) {
          if(setup.account!==safe || setup.device!==g1.address || setup.helper!==g2.address) throw new Error("Wrong Safe fixture");
          return Buffer.from(JSON.stringify({version:1,account:safe,guardians:[g1.privateKey,g2.privateKey],
            ...(setup.generation==="1" ? {generation:"1",replaces:fresh.address} : {})}),"utf8");
        },
        async restore(req) {
          const cwd=await mkdtemp(join(tmpdir(),"pqkit-safe-restore-"));
          try {
            const file=join(cwd,"backup.json");
            await writeFile(file,req.backup,{mode:0o600,flag:"wx"});
            const result=await run(process.execPath,[
              fileURLToPath(new URL("./safe-worker.js",import.meta.url)),file,String(req.port),req.successor,req.expectedGeneration==="1"?fresh.address:old.address,payer,req.expectedGeneration,
            ],{cwd,env:{HOME:cwd,TMPDIR:cwd},timeout:15000,signal:req.signal});
            const hashes=JSON.parse(result.stdout) as unknown;
            if (!Array.isArray(hashes) || hashes.length!==1 || typeof hashes[0]!=="string") throw new Error("Invalid recovery result");
            return hashes as string[];
          } finally { await rm(cwd,{recursive:true,force:true}); }
        },
        async submitPayment(req) {
          if(req.account!==safe || req.signer!==fresh.address || req.port!==port) throw new Error("Wrong Safe payment");
          return (await submit(rpc,await send(fresh,req.recipient,BigInt(req.amount)))).transactionHash;
        },
      };

      const checkRotation=async (receipt:Receipt, from:string, to:string)=>{
        const tx=await rpc<{from:string;to:string;input:string;blockHash:string;value:string}>(
          "eth_getTransactionByHash",[receipt.transactionHash]);
        const decoded=iface.decodeFunctionData("execTransaction",tx.input);
        const expected=iface.decodeFunctionData("swapOwner",decoded[2]);
        if(tx.blockHash!==receipt.blockHash || tx.to.toLowerCase()!==safe.toLowerCase() ||
          tx.from.toLowerCase()!==payer.toLowerCase() || BigInt(tx.value)!==0n ||
          decoded[0].toLowerCase()!==safe.toLowerCase() || decoded[1]!==0n || decoded[3]!==0n ||
          expected[1]!==from || expected[2]!==to) throw new Error("Recovery transaction differs from scenario");
      };

      stage="Safe old-owner positive control";
      const initial=await latest(rpc);
      const initialPayee=await balance(rpc,recipient,initial.number);
      const snap=await rpc<string>("evm_snapshot");
      const accepted=await submit(rpc,await send(old,recipient,PAYMENT_AMOUNT));
      const ok=accepted.status==="0x1" && await balance(rpc,recipient,accepted.blockNumber)===initialPayee+PAYMENT_AMOUNT
        && await balance(rpc,safe,accepted.blockNumber)===FIXTURE_BALANCE-PAYMENT_AMOUNT;
      cases.push(mark("CTRL-01",ok?"PASS":"FAIL","Old owner plus guardian can pay before rotation",evidence(accepted)));
      if (!await rpc<boolean>("evm_revert",[snap])) throw new Error("Snapshot restore failed");
      if (!ok) return;
      const before=await latest(rpc);
      if(control!=="omit-retirement"){
        stage="Safe independent backup recovery";
        const backup=await adapter.exportBackup({account:safe,device:g1.address,helper:g2.address});
        let hashes:readonly string[];
        try { hashes=await adapter.restore({backup,successor:fresh.address,port,signal,expectedGeneration:"0"}); }
        finally { backup.fill(0); }
        const hash=hashes[0];
        if(!hash || hashes.length!==1) throw new Error("Recovery evidence missing");
        const recovery=await readReceipt(rpc,hash);
        await checkRotation(recovery,old.address,fresh.address);
        const after=await latest(rpc);
        const beforeBalance=await balance(rpc,safe,before.number), afterBalance=await balance(rpc,safe,after.number);
        const beforeCode=await rpc<string>("eth_getCode",[safe,before.number]);
        const afterCode=await rpc<string>("eth_getCode",[safe,after.number]);
        const [threshold]=await safeRead(rpc,iface,safe,"getThreshold",[],after.number);
        const transferSnap=await rpc<string>("evm_snapshot");
        const stateOK=recovery.status==="0x1" && beforeBalance===FIXTURE_BALANCE && beforeBalance===afterBalance
          && beforeCode!=="0x" && beforeCode===afterCode && threshold===2n
          && await owner(fresh.address,after.number) && !(await owner(old.address,after.number))
          && await owner(g1.address,after.number) && await owner(g2.address,after.number);
        if(!stateOK){
          cases.push(mark("MIG-01","FAIL","Guardian recovery did not establish the expected Safe owner state",evidence(recovery)));
          return;
        }
        const ref=await adapter.submitPayment({account:safe,signer:fresh.address,recipient,amount:String(PAYMENT_AMOUNT),port,signal});
        const payment=await readReceipt(rpc,ref);
        const delta=await balance(rpc,recipient,payment.blockNumber)-initialPayee;
        const paid=payment.status==="0x1" && delta===PAYMENT_AMOUNT && await balance(rpc,safe,payment.blockNumber)===FIXTURE_BALANCE-PAYMENT_AMOUNT;
        cases.push(mark("MIG-01",paid?"PASS":"FAIL","Two backup owners rotate the same Safe; new owner plus guardian pays",{
          account:safe, threshold:String(threshold), balanceBefore:String(beforeBalance),balanceAfterRestore:String(afterBalance),
          recipientDelta:String(delta), recoveryHash:hash,...evidence(payment),
        }));
        if(!await rpc<boolean>("evm_revert",[transferSnap])) throw new Error("Payment snapshot restore failed");
      } else cases.push(mark("MIG-01","NOT TESTED","Intentional control omits owner rotation"));

      stage="Safe old-owner denial";
      const prior=await latest(rpc);
      const request=await send(old,recipient,PAYMENT_AMOUNT);
      let rejection:null|string=null;
      try { await rpc<string>("eth_call",[request,prior.number]); }
      catch(error) {
        if (!(error instanceof RpcError) || typeof error.payload!=="string" || !error.payload.startsWith("0x08c379a0")) throw error;
        [rejection]=ethers.AbiCoder.defaultAbiCoder().decode(["string"],"0x"+error.payload.slice(10)) as unknown as [string];
      }
      const rejected=await submit(rpc,request);
      const delta=await balance(rpc,recipient,rejected.blockNumber)-await balance(rpc,recipient,prior.number);
      const accountDelta=await balance(rpc,safe,rejected.blockNumber)-await balance(rpc,safe,prior.number);
      const wasOwner=await owner(old.address,prior.number);
      const [nonceBefore]=await safeRead(rpc,iface,safe,"nonce",[],prior.number);
      const [nonceAfter]=await safeRead(rpc,iface,safe,"nonce",[],rejected.blockNumber);
      const denied=!wasOwner && rejection==="GS026" && rejected.status==="0x0" && delta===0n && accountDelta===0n && nonceBefore===nonceAfter;
      cases.push(mark("MIG-02",denied?"PASS":"FAIL","Former Safe owner plus unchanged guardian must be rejected without a transfer",{
        account:safe, oldOwnerStillListed:wasOwner, rejection, recipientDelta:String(delta),accountDelta:String(accountDelta),
        nonceBefore:String(nonceBefore),nonceAfter:String(nonceAfter),...evidence(rejected),
      }));
      if (!next || !denied || !cases.some(x=>x.id==="MIG-01" && x.status==="PASS")) return;

      stage="Safe second owner rotation";
      const priorSecond=await latest(rpc);
      const readSafeState=async (block:string)=>{
        const [owners]=await safeRead(rpc,iface,safe,"getOwners",[],block) as unknown as [string[]];
        const [threshold]=await safeRead(rpc,iface,safe,"getThreshold",[],block);
        const [nonce]=await safeRead(rpc,iface,safe,"nonce",[],block);
        return {owners,threshold:BigInt(threshold),nonce:BigInt(nonce),
          code:await rpc<string>("eth_getCode",[safe,block]),accountBalance:await balance(rpc,safe,block),
          recipientBalance:await balance(rpc,recipient,block)};
      };
      const matches=(actual:string[], expected:string[])=>actual.length===expected.length &&
        actual.every(addr=>expected.some(x=>x.toLowerCase()===addr.toLowerCase())) && new Set(actual.map(x=>x.toLowerCase())).size===expected.length;
      const before2=await readSafeState(priorSecond.number);
      if (before2.threshold!==2n || !matches(before2.owners,[fresh.address,g1.address,g2.address]) ||
          before2.code==="0x") throw new Error("Invalid second Safe baseline");
      if (!omitSecondRotation) {
        const backup=await adapter.exportBackup({account:safe,device:g1.address,helper:g2.address,generation:"1"});
        let hashes:readonly string[];
        try { hashes=await adapter.restore({backup,successor:next.address,port,signal,expectedGeneration:"1"}); }
        finally { backup.fill(0); }
        if(hashes.length!==1 || !hashes[0]) throw new Error("Second recovery evidence missing");
        const recovered=await readReceipt(rpc,hashes[0]);
        await checkRotation(recovered,fresh.address,next.address);
        const after2=await readSafeState(recovered.blockNumber);
        const correct=recovered.status==="0x1" && BigInt(recovered.blockNumber)>BigInt(priorSecond.number) &&
          after2.threshold===2n && matches(after2.owners,[next.address,g1.address,g2.address]) &&
          after2.code===before2.code && after2.nonce===before2.nonce+1n &&
          after2.accountBalance===before2.accountBalance && after2.recipientBalance===before2.recipientBalance;
        if (!correct) {
          cases.push(mark("MIG-03","FAIL","Second owner swap did not preserve Safe account policy",evidence(recovered)));
          return;
        }
        const paid=await submit(rpc,await send(next,recipient,PAYMENT_AMOUNT));
        const final=await readSafeState(paid.blockNumber);
        const recipientDelta=final.recipientBalance-after2.recipientBalance;
        const paymentOk=paid.status==="0x1" && recipientDelta===PAYMENT_AMOUNT &&
          final.accountBalance===after2.accountBalance-PAYMENT_AMOUNT && final.nonce===after2.nonce+1n &&
          final.code===after2.code && final.threshold===2n && matches(final.owners,after2.owners);
        cases.push(mark("MIG-03",paymentOk?"PASS":"FAIL","New guardian backup rotates the same 2-of-3 Safe in a fresh worker; successor pays",{
          account:safe,threshold:String(after2.threshold),ownerCount:after2.owners.length,
          balanceBefore:String(before2.accountBalance),balanceAfterRestore:String(after2.accountBalance),
          recipientDelta:String(recipientDelta),recoveryHash:recovered.transactionHash,...evidence(paid),
        }));
        if (!paymentOk) return;
      } else {
        cases.push(mark("MIG-03","NOT TESTED","Intentional control omits the second owner swap"));
      }

      stage="Safe former-owner pair checks after the second rotation";
      const probes=[];
      for (const signer of [old,fresh]) {
        const b=await latest(rpc);
        const start=await readSafeState(b.number);
        const payment=await send(signer,recipient,PAYMENT_AMOUNT);
        let denial:string|null=null;
        try { await rpc("eth_call",[payment,b.number]); }
        catch(error) {
          if (!(error instanceof RpcError) || typeof error.payload!=="string" || !error.payload.startsWith("0x08c379a0")) throw error;
          [denial]=ethers.AbiCoder.defaultAbiCoder().decode(["string"],"0x"+error.payload.slice(10)) as unknown as [string];
        }
        const receipt=await submit(rpc,payment);
        const observed=await readSafeState(receipt.blockNumber);
        const recipientDelta=observed.recipientBalance-start.recipientBalance;
        const accountDelta=observed.accountBalance-start.accountBalance;
        const stillOwner=await owner(signer.address,b.number);
        const policyUnchanged=observed.code===start.code && observed.threshold===start.threshold && matches(observed.owners,start.owners);
        const pairDenied=!stillOwner && denial==="GS026" && receipt.status==="0x0" && policyUnchanged &&
          recipientDelta===0n && accountDelta===0n && observed.nonce===start.nonce;
        const pairPaid=stillOwner && denial===null && receipt.status==="0x1" && policyUnchanged &&
          recipientDelta===PAYMENT_AMOUNT && accountDelta===-PAYMENT_AMOUNT && observed.nonce===start.nonce+1n;
        probes.push({formerOwner:signer.address,stillOwner,rejection:denial,recipientDelta:String(recipientDelta),
          accountDelta:String(accountDelta),nonceBefore:String(start.nonce),nonceAfter:String(observed.nonce),
          pairDenied,pairPaid,...evidence(receipt)});
      }
      const observedControl=probes[0]?.pairDenied===true && probes[1]?.pairPaid===true;
      cases.push(mark("MIG-04",omitSecondRotation ? observedControl?"FAIL":"ERROR" : probes.every(x=>x.pairDenied)?"PASS":"FAIL",
        omitSecondRotation ? observedControl?"Omitting the second rotation leaves the intermediate owner able to pay (expected control)"
          :"Omission control did not produce its expected result"
          :"Both former owner pairs are rejected without payment or Safe nonce changes",{account:safe,probes}));
    });
  } catch {
    cases.push(mark("HARNESS","ERROR","Could not obtain reliable evidence at stage: "+stage));
  }
  const exitCode=finishCases(cases,secondRestore?["MIG-03","MIG-04"]:[]);
  return {schemaVersion:1,scenarioId:"safe-local",adapter:{id:"safe-upstream",contractVersion:1},control:omitSecondRotation?"omit-second-rotation":control,...(secondRestore?{secondRestore:true}:{}),environment,cases,exitCode};
}
