import { mapSerial } from "../../dist/async-control.js";
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import ts from 'typescript';
import {ethers} from 'ethers';
import {readReceipt,submit,withChain} from '../../dist/chain.js';
import {safeArtifact,safeExec,safeRead} from '../../dist/safe-common.js';

const [mode,out,...inputs]=process.argv.slice(2);
const abi=ethers.AbiCoder.defaultAbiCoder();
const hash=ethers.id('Synthetic migration conformance challenge');
const zero=ethers.ZeroAddress;
const magic='0x1626ba7e';
const one=ethers.toBeHex(1,32);
const balance=(rpc,a)=>rpc('eth_getBalance',[a,'latest']).then(BigInt);
const mark=(cases,label,evidence={})=>cases.push({label,status:'PASS',...evidence});
function decodeError(error) {
  if (typeof error.payload!=='string'||!error.payload.startsWith('0x08c379a0')) throw error;
  return abi.decode(['string'],'0x'+error.payload.slice(10))[0];
}
async function deploy(rpc,from,data) {
  const rec=await readReceipt(rpc,await rpc('eth_sendTransaction',[{from,data,gas:'0x989680'}]));
  assert.equal(rec.status,'0x1'); return ethers.getAddress(rec.contractAddress);
}

async function safe(archive) {
  const pinned='fP1jewywSwsIniM04NsqPyVRFKPMAuirC3ftA/TA4X3Zc5EnwQp/UCJUU2PL/37/z/jMo8UUaJ+pnFNWmMU7dQ==';
  assert.equal(createHash('sha512').update(readFileSync(archive)).digest('base64'),pinned);
  const standard=JSON.parse(execFileSync('/usr/bin/tar',['-xOzf',archive,'package/build/artifacts/contracts/handler/CompatibilityFallbackHandler.sol/CompatibilityFallbackHandler.json']));
  const [impl,proxy]=await Promise.all([safeArtifact('Safe'),safeArtifact('SafeProxy')]);
  const si=new ethers.Interface(impl.abi), hi=new ethers.Interface(standard.abi);
  const cases=[];
  await mapSerial([false, true], omit => withChain(async (_,rpc)=>{
    const [payer,adminFixture]=await rpc('eth_accounts');
    const keys=Array.from({length:4},()=>ethers.Wallet.createRandom());
    const [old,g1,g2,fresh]=keys;
    const master=await deploy(rpc,payer,impl.bytecode), handler=await deploy(rpc,payer,standard.bytecode);
    const acc=await deploy(rpc,payer,proxy.bytecode+abi.encode(['address'],[master]).slice(2));
    const plain=(name,args)=>si.encodeFunctionData(name,args);
    const receipt=await submit(rpc,{from:payer,to:acc,data:plain('setup',[[old.address,g1.address,g2.address],2,zero,'0x',handler,zero,0,zero])});
    assert.equal(receipt.status,'0x1');
    assert.equal((await safeRead(rpc,si,acc,'VERSION'))[0],'1.4.1');
    const digest=(await safeRead(rpc,hi,handler,'getMessageHashForSafe',[acc,abi.encode(['bytes32'],[hash])]))[0];
    const sig=(x)=>ethers.concat([x,g1].sort((a,b)=>a.address.toLowerCase().localeCompare(b.address.toLowerCase())).map(w=>w.signingKey.sign(digest).serialized));
    const valid=(x)=>safeRead(rpc,hi,acc,'isValidSignature(bytes32,bytes)',[hash,sig(x)]).then(v=>v[0]);
    const oldSig=sig(old);
    assert.equal(await valid(old),magic);
    const action=plain('enableModule',[adminFixture]);
    const admin=(x)=>safeExec(rpc,si,acc,payer,[x,g1],{to:acc,amount:0n,input:action});
    const enabled=()=>safeRead(rpc,si,acc,'isModuleEnabled',[adminFixture]).then(v=>v[0]);
    assert.equal(await enabled(),false);
    const snapshot=await rpc('evm_snapshot');
    assert.equal((await submit(rpc,await admin(old))).status,'0x1');
    assert.equal(await enabled(),true);
    assert.equal(await rpc('evm_revert',[snapshot]),true);
    if(omit) {
      assert.equal(await valid(old),magic);
      assert.equal((await submit(rpc,await admin(old))).status,'0x1');
      assert.equal(await enabled(),true);
      mark(cases,'Omit owner swap: old pair still validates app signature and can enable module');
      return;
    }
    const rotation=await submit(rpc,await safeExec(rpc,si,acc,payer,[g1,g2],{to:acc,amount:0n,input:plain('swapOwner',[ethers.toBeHex(1,20),old.address,fresh.address])}));
    assert.equal(rotation.status,'0x1');
    assert.equal((await safeRead(rpc,si,acc,'isOwner',[old.address]))[0],false);
    assert.equal((await safeRead(rpc,si,acc,'isOwner',[fresh.address]))[0],true);
    assert.equal((await safeRead(rpc,si,acc,'getThreshold'))[0],2n);
    assert.equal(await valid(fresh),magic);
    await assert.rejects(safeRead(rpc,hi,acc,'isValidSignature(bytes32,bytes)',[hash,oldSig]),e=>decodeError(e)==='GS026');
    mark(cases,'ERC-1271: old pair valid before and rejected after; new pair valid',{blockHash:rotation.blockHash});
    const nonce=(await safeRead(rpc,si,acc,'nonce'))[0];
    const req=await admin(old);
    await assert.rejects(rpc('eth_call',[req,'latest']),e=>decodeError(e)==='GS026');
    const denied=await submit(rpc,req);
    assert.equal(denied.status,'0x0');
    assert.equal((await safeRead(rpc,si,acc,'nonce'))[0],nonce);
    assert.equal(await enabled(),false);
    assert.equal((await submit(rpc,await admin(fresh))).status,'0x1');
    assert.equal(await enabled(),true);
    mark(cases,'Enable-module action: old pair valid before and rejected after; new pair succeeds',{blockHash:denied.blockHash});
  }));
  return {implementation:'Safe 1.4.1 + configured CompatibilityFallbackHandler',cases};
}

async function ambire(src,compiler) {
  const commit='550990f7d49e839693ee6421e49cda746212b1b6';
  assert.equal(execFileSync('/usr/bin/git',['-C',src,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),commit);
  assert.equal(execFileSync('/usr/bin/git',['-C',src,'status','--porcelain','--untracked-files=no'],{encoding:'utf8'}).trim(),'');
  const solc=createRequire(join(compiler,'package.json'))('solc');
  assert.match(solc.version(),/^0\.8\.19\+/);
  const name='contracts/AmbireAccount.sol';
  const input={language:'Solidity',sources:{[name]:{content:readFileSync(join(src,name),'utf8')}},settings:{
    viaIR:true,optimizer:{enabled:true,runs:1000},outputSelection:{'*':{'AmbireAccount':['abi','evm.bytecode.object']}}
  }};
  const result=JSON.parse(solc.compile(JSON.stringify(input),{import:path=>{
    if(!path.startsWith('contracts/')||path.split('/').includes('..')) return {error:'Unexpected import'};
    return {contents:readFileSync(join(src,path),'utf8')};
  }}));
  assert.deepEqual((result.errors??[]).filter(x=>x.severity==='error'),[]);
  const impl=result.contracts[name].AmbireAccount;
  // Compile the pinned upstream proxy initializer in memory, replacing only its import binding.
  const proxySource=readFileSync(join(src,'src/libs/proxyDeploy/deploy.ts'),'utf8')
    .replace("from 'ethers'",'from '+JSON.stringify(import.meta.resolve('ethers')));
  const js=ts.transpileModule(proxySource,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
  const {getProxyDeployBytecode}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
  const ai=new ethers.Interface(impl.abi);
  const cases=[];
  await mapSerial([false, true], omit => withChain(async (_,rpc)=>{
    const [admin,oldSigner,newSigner,recipient,managed]=Array.from({length:5},()=>ethers.Wallet.createRandom());
    const [payer]=await rpc('eth_accounts');
    const master=await deploy(rpc,payer,'0x'+impl.evm.bytecode.object);
    const acc=await deploy(rpc,payer,getProxyDeployBytecode(master,[admin,oldSigner].map(x=>({addr:x.address,hash:one})),{privSlot:ethers.id('ambire.smart.contracts.storage')}));
    await Promise.all([admin,oldSigner,newSigner].map(actor => rpc('anvil_setBalance', [actor.address,'0x10000000000000000'])));
    assert.equal((await submit(rpc,{from:payer,to:acc,value:'0x1000'})).status,'0x1');
    const priv=(x)=>safeRead(rpc,ai,acc,'privileges',[x.address]).then(v=>v[0]);
    assert.equal(await priv(admin),one);
    assert.equal(await priv(oldSigner),one);
    const data=(calls)=>ai.encodeFunctionData('executeBySender',[calls]);
    const contractAction=(actor,value)=>[acc,0n,ai.encodeFunctionData('setAddrPrivilege',[actor.address,value])];
    const call=async (actor,calls)=>{
      const nonce=await rpc('eth_getTransactionCount',[actor.address,'latest']);
      const signed=await actor.signTransaction({chainId:31337,nonce:Number(BigInt(nonce)),gasLimit:700000n,gasPrice:3000000000n,type:0,to:acc,data:data(calls)});
      return readReceipt(rpc,await rpc('eth_sendRawTransaction',[signed]));
    };
    const pay=[[recipient.address,100n,'0x']];
    const man=[contractAction(managed,one)];
    const appTypes={AmbireOperation:[{name:'account',type:'address'},{name:'hash',type:'bytes32'}]};
    const sig=async (actor)=>ethers.concat([await actor.signTypedData({name:'Ambire',version:'1',chainId:31337,verifyingContract:acc,salt:ethers.ZeroHash},appTypes,{account:acc,hash}),'0x01']);
    const valid=(signature)=>safeRead(rpc,ai,acc,'isValidSignature',[hash,signature]).then(v=>v[0]);
    const prior=await balance(rpc,recipient.address);
    const oldSig=await sig(oldSigner);
    assert.equal(await valid(oldSig),magic);
    assert.equal((await call(oldSigner,pay)).status,'0x1');
    assert.equal(await balance(rpc,recipient.address),prior+100n);
    const snap=await rpc('evm_snapshot');
    assert.equal((await call(oldSigner,man)).status,'0x1');
    assert.equal(await priv(managed),one);
    assert.equal(await rpc('evm_revert',[snap]),true);
    const priorAccount=await balance(rpc,acc), code=await rpc('eth_getCode',[acc,'latest']);
    const rotate=await call(admin,[contractAction(newSigner,one),...(omit?[]:[contractAction(oldSigner,ethers.ZeroHash)])]);
    assert.equal(rotate.status,'0x1');
    assert.equal(await priv(newSigner),one);
    assert.equal(await balance(rpc,acc),priorAccount);
    assert.equal(await rpc('eth_getCode',[acc,'latest']),code);
    assert.equal(await priv(admin),one);
    assert.equal(await valid(await sig(newSigner)),magic);
    assert.equal((await call(newSigner,pay)).status,'0x1');
    assert.equal(await balance(rpc,recipient.address),prior+200n);
    if(omit) {
      assert.equal(await valid(oldSig),magic);
      assert.equal((await call(oldSigner,pay)).status,'0x1');
      assert.equal(await balance(rpc,recipient.address),prior+300n);
      assert.equal((await call(oldSigner,man)).status,'0x1');
      assert.equal(await priv(managed),one);
      mark(cases,'Add successor but retain former privilege: all three old paths still accept');
      return;
    }
    assert.equal(await priv(oldSigner),ethers.ZeroHash);
    assert.equal(await valid(oldSig),'0xffffffff');
    mark(cases,'ERC-1271: old valid before and rejected after; new valid',{blockHash:rotate.blockHash});
    // Probes submit mined transactions on the same account; keep them ordered.
    await mapSerial([['Native executeBySender payment',pay],['Privilege administration',man]], async ([label,calls]) => {
      const p=await balance(rpc,recipient.address), a=await balance(rpc,acc);
      await assert.rejects(rpc('eth_call',[{from:oldSigner.address,to:acc,data:data(calls)},'latest']),e=>decodeError(e)==='INSUFFICIENT_PRIVILEGE');
      const rec=await call(oldSigner,calls);
      assert.equal(rec.status,'0x0');
      assert.equal(await balance(rpc,recipient.address),p);
      assert.equal(await balance(rpc,acc),a);
      assert.equal(await priv(managed),ethers.ZeroHash);
      mark(cases,label+': former privileged sender rejected after rotation',{blockHash:rec.blockHash});
    });
    assert.equal((await call(newSigner,man)).status,'0x1');
    assert.equal(await priv(managed),one);
  }));
  return {implementation:'Ambire v2 proxy / executeBySender',commit,compiler:solc.version(),cases};
}
const run = new Map([['safe', safe], ['ambire', ambire]]).get(mode);
assert.ok(run, 'Expected safe or ambire');
const report = await run(...inputs);
writeFileSync(out,JSON.stringify({chainId:31337,...report},null,2)+'\n',{flag:'wx'});
console.log(report.implementation,report.cases.length+' checks passed');
