import { foundryTool } from "../../dist/local-tools.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { BrowserProvider, Contract, ContractFactory, Wallet, getBytes, id,
  keccak256, toBeHex } from "ethers";
import { makeRpc, quantity, RpcError } from "../../dist/chain.js";
import { verifyMlDsa65Signature } from "pq-wallet-migration-kit";

const epAddress = "0x4337084d9e255ff0702461cf8895ce9e3b5ff108";
const tuple = "(address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData,bytes signature)";
const epAbi = [
  "function getNonce(address,uint192) view returns (uint256)",
  `function getUserOpHash(${tuple}) view returns (bytes32)`,
  `function handleOps(${tuple}[] ops,address payable beneficiary)`,
  "function depositTo(address) payable",
  "function balanceOf(address) view returns (uint256)",
  "error FailedOp(uint256 opIndex,string reason)",
  "event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)",
];
const networks = [
  ["mainnet", 1, "ethereum-rpc.publicnode.com", 26599913, "0xf5f5eede77cda256e06dca1989b6e7e5d0081adf16ec2a36726ae76bf5eb4055"],
  ["sepolia", 11155111, "ethereum-sepolia-rpc.publicnode.com", 12309047, "0xedba53c3cd0b111f55e016976252f1297ed6a67c2d63ce71703fc6cece022676"],
  ["hoodi", 560048, "ethereum-hoodi-rpc.publicnode.com", 4185139, "0xdf8e33037a4c8f87d7164d8b53290f8a238b051b7279cfccea5e7b57b3b77058"],
];
const [artifactDir, ...unexpected] = process.argv.slice(2);
assert.ok(artifactDir && unexpected.length === 0);
const load = (file, contract) => JSON.parse(readFileSync(`${artifactDir}/${file}.sol/${contract}.json`, "utf8"));
const big = 10n ** 18n;
const txGas = 15_900_000n;
const appChallenge = id("synthetic ERC-1271 app authorization");
const context = Buffer.from("WalletMigrationKit/PQ-EVM-v1");
const pack128 = (hi, lo) => toBeHex((BigInt(hi) << 128n) | BigInt(lo), 32);

async function remoteRead(url, method, params = []) {
  // This allowlist is the only direct public RPC use in this runner.
  assert.ok(["eth_chainId", "eth_getBlockByNumber", "eth_getCode"].includes(method));
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const payload = await response.json();
  if (!response.ok || payload.error || payload.result == null) throw new Error("Public RPC read failed: " + method);
  return payload.result;
}

async function withFork(url, block, chainId, fn) {
  const child = spawn(foundryTool("anvil"), [
    "--host", "127.0.0.1", "--port", "0", "--fork-url", url,
    "--fork-block-number", String(block), "--chain-id", String(chainId),
  ], { stdio: ["ignore", "pipe", "pipe"] });
  const closed = once(child, "close").catch(() => {});
  child.stderr.resume();
  try {
    const port = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Anvil fork startup timeout")), 30000);
      let out = "";
      child.stdout.setEncoding("utf8").on("data", chunk => {
        out = (out + chunk).slice(-8192);
        const m = /Listening on 127\.0\.0\.1:(\d+)/.exec(out);
        if (m) { clearTimeout(timeout); resolve(Number(m[1])); }
      });
      child.once("error", e => { clearTimeout(timeout); reject(e); });
      child.once("exit", () => { clearTimeout(timeout); reject(new Error("Anvil fork exited")); });
    });
    const loopback = makeRpc(port);
    assert.equal(Number(await loopback("eth_chainId")), chainId);
    // BrowserProvider never points at a public endpoint.
    return await fn(loopback);
  } finally {
    if (child.pid && child.exitCode === null) child.kill();
    const force = setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, 2000);
    try { await closed; } finally { clearTimeout(force); }
  }
}

async function run([name, chainId, host, block, expectedBlockHash]) {
  const url = "https://" + host;
  const blockTag = quantity(BigInt(block));
  assert.equal(Number(await remoteRead(url, "eth_chainId")), chainId);
  const snapshot = await remoteRead(url, "eth_getBlockByNumber", [blockTag, false]);
  assert.equal(snapshot.hash, expectedBlockHash);
  const epCode = await remoteRead(url, "eth_getCode", [epAddress, blockTag]);
  assert.notEqual(epCode, "0x");
  return withFork(url, block, chainId, async rpc => {
    assert.equal((await rpc("eth_getBlockByNumber", [blockTag, false])).hash, expectedBlockHash);
    assert.equal(await rpc("eth_getCode", [epAddress, blockTag]), epCode);
    const provider = new BrowserProvider({ request: ({method, params}) => rpc(method, params ?? []) });
    const sponsor = Wallet.createRandom().address;
    const recipient = Wallet.createRandom().address;
    const beneficiary = Wallet.createRandom().address;
    await rpc("anvil_setBalance", [sponsor, quantity(10n * big)]);
    await rpc("anvil_impersonateAccount", [sponsor]);
    await rpc("evm_setAutomine", [true]);
    async function send(to, data = "0x", value = 0n) {
      const latest = await rpc("eth_getBlockByNumber", ["latest", false]);
      const tip = 1_000_000_000n;
      const maxFee = 2n * BigInt(latest.baseFeePerGas ?? "0x00") + tip;
      const tx = {from: sponsor, data, gas: quantity(txGas), value: quantity(value),
        maxFeePerGas: quantity(maxFee), maxPriorityFeePerGas: quantity(tip), ...(to ? {to} : {})};
      const hash = await rpc("eth_sendTransaction", [tx]);
      let receipt;
      for (let i=0; i<20 && !receipt; ++i) {
        receipt = await rpc("eth_getTransactionReceipt", [hash]);
        if (!receipt) await new Promise(resolve => setTimeout(resolve,150));
      }
      assert.ok(receipt, "Synthetic transaction stayed pending");
      assert.equal(receipt.status, "0x1", "Local transaction reverted");
      return receipt;
    }
    const deploy = async (file, contract, args) => {
      const a = load(file, contract);
      const {data} = await new ContractFactory(a.abi, a.bytecode.object).getDeployTransaction(...args);
      const receipt = await send(undefined,data);
      assert.ok(receipt.contractAddress);
      return new Contract(receipt.contractAddress,a.abi,provider);
    };
    const verifier = await deploy("PqMigrationFixture", "FixtureMlDsa65Verifier", []);
    const oldKey = Wallet.createRandom();
    const wallet = await deploy("PqEntryPointFixture", "PqEntryPointFixture", [epAddress, oldKey.address, await verifier.getAddress()]);
    const walletAddress = await wallet.getAddress();
    const ep = new Contract(epAddress, epAbi, provider);
    const keys = generateKeyPairSync("ml-dsa-65");
    const pk = keys.publicKey.export({format: "raw-public"});
    const balance = async a => BigInt(await rpc("eth_getBalance", [a, "latest"]));
    const code = async () => keccak256(await rpc("eth_getCode", [walletAddress, "latest"]));
    await send(walletAddress, "0x", 1000n);
    await send(epAddress, ep.interface.encodeFunctionData("depositTo", [walletAddress]), 3n * big);
    const state = async () => ({
      nonce: await ep.getNonce(walletAddress, 0), balance: await balance(walletAddress),
      recipient: await balance(recipient), deposit: await ep.balanceOf(walletAddress), code: await code(),
    });
    const pqSign = digest => {
      const message = getBytes(digest);
      const signature = sign(null, message, {key: keys.privateKey, context});
      assert.equal(verifyMlDsa65Signature({publicKey: pk, message, signature, context}), true);
      return signature;
    };
    const payloadFor = async (callData, pq, migration = false) => {
      const op = {
        sender: walletAddress, nonce: await ep.getNonce(walletAddress, 0), initCode: "0x", callData,
        accountGasLimits: pack128(pq ? 12_000_000 : 400_000, migration ? 1_900_000 : 220_000),
        preVerificationGas: 190_000,
        gasFees: pack128(1_000_000_000n, 100_000_000_000n), paymasterAndData: "0x", signature: "0x",
      };
      const hash = await ep.getUserOpHash(op);
      const digest = await wallet.authDigest(hash, false);
      op.signature = pq ? pqSign(digest) : oldKey.signingKey.sign(digest).serialized;
      return { op, hash };
    };
    const apply = async ({op,hash}) => {
      const receipt = await send(epAddress, ep.interface.encodeFunctionData("handleOps", [[op],beneficiary]));
      const events = receipt.logs.filter(l => l.address.toLowerCase() === epAddress).flatMap(l => {
        const parsed = ep.interface.parseLog(l);
        return parsed?.name === "UserOperationEvent" ? [parsed] : [];
      });
      assert.equal(events.length,1);
      const args = events[0].args;
      assert.equal(args.userOpHash,hash);
      assert.equal(args.sender.toLowerCase(),walletAddress.toLowerCase());
      assert.equal(args.nonce,op.nonce);
      assert.equal(args.success,true, "EntryPoint included UserOp but account execution failed");
      return receipt;
    };
    async function requireFailedOp(op, reason) {
      try {
        await rpc("eth_call", [{from:sponsor,to:epAddress,gas:quantity(txGas),
          data:ep.interface.encodeFunctionData("handleOps",[[op],beneficiary])},"latest"]);
      } catch (error) {
        if (!(error instanceof RpcError) || typeof error.payload !== "string") {
          throw new Error("Expected " + reason + "; RPC did not return a revert payload");
        }
        const parsed = ep.interface.parseError(error.payload);
        assert.equal(parsed?.name, "FailedOp", "Expected EntryPoint FailedOp: " + reason);
        assert.equal(parsed.args[0], 0n);
        assert.equal(parsed.args[1], reason, "Expected " + reason + "; observed " + parsed.args[1]);
        return;
      }
      assert.fail("Expected EntryPoint FailedOp: " + reason);
    }

    const payment = wallet.interface.encodeFunctionData("executePayment",[recipient,100n]);
    const migration = wallet.interface.encodeFunctionData("executeMigration",[pk]);
    const baseline = await state();
    const legacyApp = oldKey.signingKey.sign(await wallet.authDigest(appChallenge,true)).serialized;
    assert.equal(await wallet.isValidSignature(appChallenge,legacyApp),"0x1626ba7e");
    await apply(await payloadFor(payment,false));
    const preMigration = await state();
    assert.equal(preMigration.recipient,baseline.recipient+100n);
    assert.equal(preMigration.balance,baseline.balance-100n);
    assert.equal(preMigration.nonce,baseline.nonce+1n);

    await apply(await payloadFor(migration,false,true));
    const post = await state();
    assert.equal(post.balance,preMigration.balance);
    assert.equal(post.code,preMigration.code);
    assert.equal(post.nonce,preMigration.nonce+1n);
    assert.ok(post.deposit < preMigration.deposit); // EntryPoint paid execution from deposit
    assert.equal(await wallet.legacySigner(),"0x0000000000000000000000000000000000000000");
    assert.equal(await wallet.isPq(),true);
    const newAppDigest = await wallet.authDigest(appChallenge,true);
    assert.equal(await wallet.isValidSignature(appChallenge,pqSign(newAppDigest),{gasLimit:txGas}),"0x1626ba7e");
    assert.equal(await wallet.isValidSignature(appChallenge,oldKey.signingKey.sign(newAppDigest).serialized),"0xffffffff");

    const retired = (await payloadFor(payment,false)).op;
    await requireFailedOp(retired,"AA24 signature error");
    const pq = await payloadFor(payment,true);
    const tampered = {...pq.op,callData:wallet.interface.encodeFunctionData("executePayment",[recipient,101n])};
    await requireFailedOp(tampered,"AA24 signature error");
    assert.deepEqual(await state(),post);
    const receipt = await apply(pq);
    const paid = await state();
    assert.equal(paid.nonce,post.nonce+1n);
    assert.equal(paid.recipient,post.recipient+100n);
    assert.equal(paid.balance,post.balance-100n);
    assert.equal(paid.code,post.code);
    // With the original nonce and signature, EntryPoint rejects a previously successful UserOp.
    await requireFailedOp(pq.op,"AA25 invalid account nonce");
    assert.deepEqual(await state(),paid);
    return {
      network:name,chainId,anchorBlock:block,anchorBlockHash:expectedBlockHash,
      entryPoint:epAddress,entryPointCodeHash:keccak256(epCode),
      entryPointDeploymentMatchedFork:true, liveBroadcast:false,
      checks:["legacy-userop-and-app-ok","migration-userop-ok","same-address-code-and-balance",
        "pq-userop-and-app-ok","legacy-and-tampered-userops-AA24","legacy-app-denied","replay-AA25"],
      pqHandleOpsGas:BigInt(receipt.gasUsed).toString(),
    };
  });
}
const results = await Promise.allSettled(networks.map(run));
const runs = results.map((r,i) => r.status === "fulfilled" ? r.value : {
  network:networks[i][0],error:r.reason?.shortMessage ?? r.reason?.message ?? String(r.reason),
});
console.log(JSON.stringify({schemaVersion:1, scope:"Public chain reads; all writes on disposable loopback forks", runs},null,2));
if (results.some(r => r.status === "rejected")) process.exitCode = 1;
