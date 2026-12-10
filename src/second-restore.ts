import { mapSerial } from "./async-control.js";
import type { WalletAdapter } from "./adapter.js";
import { RpcError, submit, type Block, type Receipt, type Rpc, type Tx } from "./chain.js";
import { approval, balance, payment, PAYMENT_AMOUNT, selector, view, words } from "./fixture.js";
import { mark, type Case } from "./verdict.js";

export const SECOND_REQUIRED = ["MIG-03","MIG-04","RECOVERY-REENROLL"] as const;
type Context = {
  rpc: Rpc; port: number; signal: AbortSignal;
  account: string; recipient: string; device: string; helper: string;
  old: string; intermediate: string; successor: string;
  firstBackup: Uint8Array; stale: boolean; adapter: WalletAdapter; cases: Case[];
  checkSubmission: (rpc: Rpc, hash: string, expected: Tx) => Promise<Receipt>;
};
const receiptEvidence = (r: Receipt) => ({receiptStatus:r.status,transactionHash:r.transactionHash,blockHash:r.blockHash});

export async function verifySecondRestore(c: Context) {
  const {rpc,account,recipient,device,helper,old,intermediate,successor,adapter,cases}=c;
  const latest = () => rpc<Block>("eth_getBlockByNumber",["latest",false]);
  const getState = async (b: Block) => ({
    owner:"0x"+(await view(rpc,account,"owner()",b.number)).slice(-40).toLowerCase(),
    generation:BigInt(await view(rpc,account,"generation()",b.number)),
    code:await rpc<string>("eth_getCode",[account,b.number]),
    accountBalance:await balance(rpc,account,b.number),
    recipientBalance:await balance(rpc,recipient,b.number),
    oldRetired:BigInt(await view(rpc,account,"retired(address)",b.number,words(old)))===1n,
    intermediateRetired:BigInt(await view(rpc,account,"retired(address)",b.number,words(intermediate)))===1n,
  });
  const approve = selector("approve(address,uint64)");
  async function revertSelector(tx: Tx, b: Block) {
    try { await rpc("eth_call",[tx,b.number]); return null; }
    catch (err) {
      if (!(err instanceof RpcError) || typeof err.payload!=="string" || !/^0x[0-9a-f]+$/i.test(err.payload)) throw err;
      return err.payload;
    }
  }
  const before=await latest();
  const previous=await getState(before);
  if (previous.generation!==1n || previous.owner!==intermediate.toLowerCase() || !previous.oldRetired ||
      previous.intermediateRetired || previous.code==="0x") throw new Error("Second restore baseline invalid");

  const nextBackup = c.stale ? c.firstBackup
    : await adapter.exportBackup({account,device,helper,generation:"1"});
  const backupChanged = !Buffer.from(nextBackup).equals(c.firstBackup);
  if (backupChanged === c.stale) throw new Error("Unexpected backup identity");
  const expectedGeneration = c.stale ? "0" : "1";
  const firstApproval = approval(device,account,successor,approve,BigInt(expectedGeneration));
  const staleSelector = c.stale ? await revertSelector(firstApproval,before) : null;
  // The bundled adapter starts a new worker and creates a new temporary HOME.
  const hashes=await adapter.restore({backup:nextBackup,successor,port:c.port,signal:c.signal,expectedGeneration});
  if (!Array.isArray(hashes) || hashes.length < 1 || hashes.length > 2 || new Set(hashes).size!==hashes.length) {
    throw new Error("Invalid second recovery receipt list");
  }
  const approvals = await Promise.all(hashes.map((hash, index) => c.checkSubmission(
    rpc, hash, approval(index === 0 ? device : helper, account, successor, approve, BigInt(expectedGeneration)))));
  const ordered = approvals.every((r, i) => BigInt(r.blockNumber) > BigInt(approvals[i - 1]?.blockNumber ?? before.number));
  if (!ordered) throw new Error("Second recovery receipts out of order");
  const restoredBlock=await latest();
  const restored=await getState(restoredBlock);
  const rejected=approvals.find(r=>r.status==="0x0");
  const observed={account,backupChanged,generation:String(restored.generation),owner:restored.owner,
    balanceBefore:String(previous.accountBalance),balanceAfterRestore:String(restored.accountBalance),
    oldRetired:restored.oldRetired,intermediateRetired:restored.intermediateRetired,approvalReceipts:approvals.map(receiptEvidence)};
  if (c.stale) {
    const expectedDenial = approvals.length===1 && rejected && staleSelector===selector("BadGeneration()") &&
      restored.generation===previous.generation && restored.owner===previous.owner && restored.code===previous.code &&
      restored.oldRetired===previous.oldRetired && restored.intermediateRetired===previous.intermediateRetired &&
      restored.accountBalance===previous.accountBalance && restored.recipientBalance===previous.recipientBalance;
    cases.push(mark("MIG-03",expectedDenial?"FAIL":"ERROR",expectedDenial
      ?"Stale generation-0 backup was rejected in the second recovery (expected control)"
      :"Stale-backup control did not produce its expected rejection",
    {...observed,policySelector:staleSelector,...(rejected && receiptEvidence(rejected))}));
    return;
  }
  if (rejected) {
    cases.push(mark("MIG-03","FAIL","Second recovery approval reverted",
      {...observed,...receiptEvidence(rejected)}));
    return;
  }
  if (approvals.length!==2 || approvals.some(r=>r.status!=="0x1")) throw new Error("Incomplete second recovery");
  const consistent = restored.owner===successor.toLowerCase() && restored.generation===2n && restored.code===previous.code &&
    restored.oldRetired && restored.intermediateRetired && restored.accountBalance===previous.accountBalance &&
    restored.recipientBalance===previous.recipientBalance;
  if (!consistent) {
    cases.push(mark("MIG-03","FAIL","Second recovery did not preserve account and retirement state",observed));
    return;
  }
  const hash=await adapter.submitPayment({account,signer:successor,recipient,amount:String(PAYMENT_AMOUNT),port:c.port,signal:c.signal});
  const fresh=await c.checkSubmission(rpc,hash,payment(successor,account,recipient));
  const paid=await getState({number:fresh.blockNumber,hash:fresh.blockHash});
  const delta=paid.recipientBalance-restored.recipientBalance;
  const paidOk=fresh.status==="0x1" && delta===PAYMENT_AMOUNT && paid.accountBalance===restored.accountBalance-PAYMENT_AMOUNT &&
    paid.owner===restored.owner && paid.generation===2n && paid.code===restored.code && paid.oldRetired && paid.intermediateRetired;
  cases.push(mark("MIG-03",paidOk?"PASS":"FAIL","New backup restores the same account in a fresh worker, and successor can pay",
    {...observed,recipientDelta:String(delta),...receiptEvidence(fresh)}));
  if (!paidOk) return;

  async function confirmDenial(tx: Tx, expected: string) {
    const block=await latest();
    const policySelector=await revertSelector(tx,block);
    const receipt=await submit(rpc,tx);
    const state=await getState({number:receipt.blockNumber,hash:receipt.blockHash});
    const stable=(Object.keys(state) as (keyof typeof state)[]).every(k=>state[k]===paid[k]);
    return {...receiptEvidence(receipt),policySelector,unchanged:stable,denied:policySelector===expected && receipt.status==="0x0" && stable};
  }
  const notOwner=selector("NotOwner()");
  const spendProbes = await mapSerial([old, intermediate], async retired => ({
    retired, ...await confirmDenial(payment(retired, account, recipient), notOwner),
  }));
  cases.push(mark("MIG-04",spendProbes.every(x=>x.denied)?"PASS":"FAIL","Both retired signers are denied payment after the second restore",{probes:spendProbes}));

  const badSuccessor=selector("BadSuccessor()");
  const reenrollPairs = [old, intermediate].flatMap(retired => [device, helper].map(factor => ({ retired, factor })));
  const reenrollProbes = await mapSerial(reenrollPairs, async ({ retired, factor }) => ({
    retired, factor, ...await confirmDenial(approval(factor, account, retired, approve, 2n), badSuccessor),
  }));
  cases.push(mark("RECOVERY-REENROLL",reenrollProbes.every(x=>x.denied)?"PASS":"FAIL",
    "Both recovery factors are denied re-enrolling either former signer",{probes:reenrollProbes}));
}
