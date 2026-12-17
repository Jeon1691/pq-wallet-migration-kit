import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Interface, TypedDataEncoder, Wallet, id } from "ethers";
import { GAS_LIMIT, readReceipt, withChain } from "../../dist/chain.js";
import { foundryTool } from "../../dist/local-tools.js";
import { evaluateAuthorityCoverage } from "../../dist/sdk.js";
import { assessRecoveryCheckpoint, readFinalizedCheckpoint } from "./recovery-checkpoint.mjs";

const root = fileURLToPath(new URL("../../fixtures/reference", import.meta.url));
const artifact = execFileSync(foundryTool("forge"), [
  "inspect", "--offline", "--root", root, "ScopedPayment", "bytecode",
], { encoding: "utf8", timeout: 60_000 }).trim();
const abi = new Interface(["function rotate(address)", "function pay(address)", "function isValidSignature(bytes32,bytes) view returns (bytes4)"]);
const binding = { role: "former-owner", action: "transfer-one-wei", domain: "payment" };
const appBinding = { role: "former-owner", action: "approve-app-challenge", domain: "app-signature" };
const args = process.argv.slice(2);
const recoveryCheckpoints = args.length === 1 && args[0] === "--recovery-checkpoints";
const appSignatures = recoveryCheckpoints || (args.length === 1 && args[0] === "--app-signatures");
assert.ok(args.length === 0 || appSignatures, "Unsupported argument");
const types = { AppChallenge: [{ name: "challenge", type: "bytes32" }] };
// One in-memory, disposable wallet pair per fixture run. The same pair on
// both loopback chains preserves the same-address migration control.
const previous = Wallet.createRandom();
const replacement = Wallet.createRandom();
const recipient = Wallet.createRandom().address;

async function checkAppSignatures({ rpc, address }, chainId, stage, rotated, block) {
  const domain = { name: "Wallet Migration Kit fixture", version: "1", chainId, verifyingContract: address };
  const challenge = id(`test-only:app-approval:${stage}:${chainId}:${block.blockHash}`);
  const digest = TypedDataEncoder.hash(domain, types, { challenge });
  async function verify(signature) {
    const data = abi.encodeFunctionData("isValidSignature", [digest, signature]);
    const raw = await rpc("eth_call", [{ to: address, data }, { blockHash: block.blockHash, requireCanonical: true }]);
    const [magic] = abi.decodeFunctionResult("isValidSignature", raw);
    assert.ok(["0x1626ba7e", "0xffffffff"].includes(magic));
    return magic === "0x1626ba7e";
  }
  const formerAccepted = await verify(await previous.signTypedData(domain, types, { challenge }));
  const newAccepted = await verify(await replacement.signTypedData(domain, types, { challenge }));
  const active = rotated ? replacement : previous;
  const wrongDomainAccepted = await verify(await active.signTypedData({
    ...domain, chainId: chainId === 31337 ? 31338 : 31337,
  }, types, { challenge }));
  const alteredAccepted = await verify(await active.signTypedData(domain, types, { challenge: id(`modified:${challenge}`) }));
  assert.deepEqual([formerAccepted, newAccepted, wrongDomainAccepted, alteredAccepted], [!rotated, rotated, false, false]);
  return { challenge, digest, blockHash: block.blockHash, formerAccepted, newAccepted, wrongDomainAccepted, alteredAccepted };
}


async function submitFixture(rpc, chainId, signer, tx) {
  const nonce = BigInt(await rpc("eth_getTransactionCount", [signer.address, "pending"]));
  const gasPrice = BigInt(await rpc("eth_gasPrice"));
  const signed = await signer.signTransaction({
    ...tx, chainId, nonce, gasPrice, gasLimit: BigInt(GAS_LIMIT), type: 0,
  });
  return readReceipt(rpc, await rpc("eth_sendRawTransaction", [signed]));
}

async function setup(rpc, chainId) {
  assert.deepEqual(await rpc("eth_accounts"), []);
  const [old, next] = [previous.address, replacement.address];
  assert.equal(new Set([old, next, recipient]).size, 3);
  for (const account of [old, next]) {
    await rpc("anvil_setBalance", [account, "0xde0b6b3a7640000"]); // 1 fixture ETH
  }
  const deploy = await submitFixture(rpc, chainId, previous, {data: artifact});
  assert.equal(deploy.status, "0x1");
  assert.ok(deploy.contractAddress);
  return {rpc, chainId, old, next, recipient, address: deploy.contractAddress};
}

async function rotate({rpc, chainId, next, address}) {
  const receipt = await submitFixture(rpc, chainId, previous, {
    to: address, data: abi.encodeFunctionData("rotate", [next]),
  });
  assert.equal(receipt.status, "0x1");
}

async function payment({rpc, chainId, address, recipient}, signer) {
  const balance = async () => BigInt(await rpc("eth_getBalance", [recipient, "latest"]));
  const before = await balance();
  const receipt = await submitFixture(rpc, chainId, signer, {
    to: address, value: 1n, data: abi.encodeFunctionData("pay", [recipient]),
  });
  assert.ok(["0x0", "0x1"].includes(receipt.status));
  const accepted = receipt.status === "0x1";
  assert.equal(await balance() - before, accepted ? 1n : 0n);
  return { accepted, receipt };
}

async function observe(chain, chainId, stage, rotated) {
  const prior = await payment(chain, previous);
  const current = await payment(chain, replacement);
  assert.equal(current.accepted, rotated, "new-key control");
  const app = appSignatures ? await checkAppSignatures(chain, chainId, stage, rotated, current.receipt) : null;
  const report = evaluateAuthorityCoverage({
    accountRef: `eip155:${chainId}:${chain.address}`,
    credentialRef: chain.old,
    snapshotRef: `eip155:${chainId}:${current.receipt.blockHash}`,
    inventory: { status: "enumerated", evidenceRef: "ScopedPayment.sol", bindings: app ? [binding, appBinding] : [binding] },
    checks: [{
      ...binding, expected: rotated ? "deny" : "allow", observed: prior.accepted ? "allow" : "deny",
      evidenceRef: `eip155:${chainId}:${prior.receipt.transactionHash}`,
    }, ...(app ? [{
      ...appBinding, expected: rotated ? "deny" : "allow", observed: app.formerAccepted ? "allow" : "deny",
      evidenceRef: `eip155:${chainId}:${app.blockHash}:${app.digest}`,
    }] : [])],
  });
  assert.ok(report.checks.every(check => check.verdict === "PASS"));
  assert.equal(report.migrationRetirement, rotated ? "UNVERIFIED" : "NOT RETIRED");
  return app ? { ...report, appSignatureEvidence: app } : report;
}

function aggregate(verdicts) {
  if (verdicts.includes("NOT RETIRED")) return "NOT RETIRED";
  if (verdicts.length > 0 && verdicts.every(v => v === "CONFIRMED IN SCOPE")) return "CONFIRMED IN SCOPE";
  return "UNVERIFIED";
}

// Advance simulated Anvil finality without waiting for real consensus.
async function finalize(...chains) {
  await Promise.all(chains.map(({rpc}) => rpc("anvil_mine", ["0x41"])));
}

async function recoveryCases(home, remote, readStages) {
  const directory = await mkdtemp(join(tmpdir(), "kit-recovery-checkpoint-"));
  try {
    return await runRecoveryCases(home, remote, readStages, directory);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
}

async function runRecoveryCases(home, remote, readStages, directory) {
  const save = (name, value) => writeFile(join(directory, name), JSON.stringify(value), {mode: 0o600});
  const restore = async name => JSON.parse(await readFile(join(directory, name), "utf8"));
  const anchors = [home, remote].map(({rpc, address, next}, i) => ({
    rpc, chainId: 31337 + i, account: address, intendedOwner: next,
  }));
  const before = await readStages("before", false, false);
  await finalize(home, remote);
  await save("before.json", await readFinalizedCheckpoint(anchors));

  await rotate(home);
  const homeOnly = await readStages("home-only", true, false);
  await finalize(home, remote);
  const partial = await readFinalizedCheckpoint(anchors);
  assert.deepEqual(partial.map(row => row.owner), [home.next, remote.old].map(x => x.toLowerCase()));
  await save("home-only.json", partial);
  const homeEvidence = await assessRecoveryCheckpoint(anchors, await restore("home-only.json"));
  assert.equal(homeEvidence.evidence, "rotation-not-observed");

  await rotate(remote);
  const both = await readStages("both", true, true);
  await finalize(home, remote);
  const currentAtRotation = await readFinalizedCheckpoint(anchors);
  assert.deepEqual(currentAtRotation.map(row => row.owner), [home.next, remote.next].map(x => x.toLowerCase()));
  await save("both-rotated.json", currentAtRotation);
  await finalize(home, remote);
  const current = await readFinalizedCheckpoint(anchors);
  assert.ok(current.every((row, i) => BigInt(row.blockNumber) > BigInt(currentAtRotation[i].blockNumber)));

  await save("current.json", current);
  const revise = (field, value) => current.map((row, i) => i === 1 ? {...row, [field]: value} : row);
  const rejectStateRpc = anchors.map((anchor, i) => i === 1 ? {
    ...anchor, rpc: (method, params) => method === "eth_call"
      ? Promise.reject(new Error("local RPC fault control")) : anchor.rpc(method, params),
  } : anchor);
  const canonicalLookupMismatch = anchors.map((anchor, i) => i === 1 ? {
    ...anchor, rpc: async (method, params) => {
      const result = await anchor.rpc(method, params);
      return method === "eth_getBlockByNumber" && params[0] === current[1].blockNumber
        ? {...result, hash: "0x" + "cd".repeat(32)} : result;
    },
  } : anchor);
  const cases = [
    ["current", await restore("current.json"), "matches-finalized"],
    ["restored-pre-rotation", await restore("before.json"), "stale-or-mismatched"],
    ["restored-home-only", await restore("home-only.json"), "stale-or-mismatched"],
    ["restored-both-with-same-owners", await restore("both-rotated.json"), "stale-or-mismatched"],
    ["missing-cache", null, "missing"],
    ["missing-chain", current.slice(0, 1), "invalid"],
    ["wrong-chain", revise("chainId", 31339), "stale-or-mismatched"],
    ["duplicate-chain", revise("chainId", 31337), "invalid"],
    ["wrong-account", revise("account", remote.old.toLowerCase()), "stale-or-mismatched"],
    ["tampered-owner", revise("owner", remote.old.toLowerCase()), "stale-or-mismatched"],
    ["wrong-block-number", revise("blockNumber", currentAtRotation[1].blockNumber), "stale-or-mismatched"],
    ["invalid-block-quantity", revise("blockNumber", "0x0" + current[1].blockNumber.slice(2)), "invalid"],
    ["tampered-hash", revise("blockHash", "0x" + "ab".repeat(32)), "stale-or-mismatched"],
    ["live-state-unavailable", await restore("current.json"), "live-anchor-unavailable", rejectStateRpc],
    ["simulated-canonical-lookup-mismatch", await restore("current.json"), "live-anchor-unavailable", canonicalLookupMismatch],
  ];
  const bothEvidence = await Promise.all(cases.map(async ([scenario, restored, expected, source = anchors]) => {
    const evidence = await assessRecoveryCheckpoint(source, restored);
    assert.deepEqual(evidence, {
      evidence: expected, reviewEligible: expected === "matches-finalized",
      automaticResume: false, recoveryRetirement: "UNVERIFIED",
    });
    return {scenario, ...evidence};
  }));
  return [before, {...homeOnly, recoveryCheckpoint: homeEvidence}, {...both, recoveryCheckpoints: bothEvidence}];
}

const stages = await withChain(async (_, homeRpc) => withChain(async (_, remoteRpc) => {
  const home = await setup(homeRpc, 31337);
  const remote = await setup(remoteRpc, 31338);
  assert.equal(home.address, remote.address);
  assert.equal(home.old, remote.old);
  async function stage(name, homeRotated, remoteRotated) {
    const chains = [await observe(home, 31337, name, homeRotated), await observe(remote, 31338, name, remoteRotated)];
    const paymentVerdicts = chains.map(chain => chain.authorityDomains.find(row => row.domain === "payment").retirement);
    assert.deepEqual(paymentVerdicts, [homeRotated, remoteRotated].map(value => value ? "CONFIRMED IN SCOPE" : "NOT RETIRED"));
    return { name, chains, paymentRetirement: aggregate(paymentVerdicts),
      ...(appSignatures ? { appSignatureRetirement: aggregate(chains.map(chain =>
        chain.authorityDomains.find(row => row.domain === "app-signature").retirement)) } : {}),
      migrationRetirement: aggregate(chains.map(chain => chain.migrationRetirement)) };
  }
  if (recoveryCheckpoints) return recoveryCases(home, remote, stage);
  const before = await stage("before", false, false);
  await rotate(home);
  const homeOnly = await stage("home-only", true, false);
  await rotate(remote);
  const both = await stage("both", true, true);
  return [before, homeOnly, both];
}, 0, 31338), 0);
assert.deepEqual(stages.map(stage => [stage.paymentRetirement, stage.migrationRetirement]), [
  ["NOT RETIRED", "NOT RETIRED"], ["NOT RETIRED", "NOT RETIRED"], ["CONFIRMED IN SCOPE", "UNVERIFIED"],
]);
if (appSignatures) {
  assert.deepEqual(stages.map(stage => stage.appSignatureRetirement), ["NOT RETIRED", "NOT RETIRED", "CONFIRMED IN SCOPE"]);
  assert.equal(new Set(stages.flatMap(stage => stage.chains.map(chain => chain.appSignatureEvidence.challenge))).size, 6);
}
console.log(JSON.stringify({ scope: appSignatures ? "synthetic payment and EIP-1271 app-signature; no bridge or cross-chain propagation" : "synthetic payment only; no bridge or cross-chain propagation", stages }, null, 2));
