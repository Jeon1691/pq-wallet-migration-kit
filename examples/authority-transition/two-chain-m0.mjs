import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { HDNodeWallet, Interface, TypedDataEncoder, id } from "ethers";
import { submit, withChain } from "../../dist/chain.js";
import { foundryTool } from "../../dist/local-tools.js";
import { evaluateAuthorityCoverage } from "../../dist/sdk.js";

const root = fileURLToPath(new URL("../../fixtures/reference", import.meta.url));
const artifact = execFileSync(foundryTool("forge"), [
  "inspect", "--offline", "--root", root, "ScopedPayment", "bytecode",
], { encoding: "utf8", timeout: 60_000 }).trim();
const abi = new Interface(["function rotate(address)", "function pay(address)", "function isValidSignature(bytes32,bytes) view returns (bytes4)"]);
const binding = { role: "former-owner", action: "transfer-one-wei", domain: "payment" };
const appBinding = { role: "former-owner", action: "approve-app-challenge", domain: "app-signature" };
const args = process.argv.slice(2);
assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--app-signatures"), "Unsupported argument");
const appSignatures = args.length === 1;
const types = { AppChallenge: [{ name: "challenge", type: "bytes32" }] };
// Public Anvil development seed; never used with a non-loopback RPC.
const syntheticSeed = "test test test test test test test test test test test junk";
const syntheticSigner = index => HDNodeWallet.fromPhrase(syntheticSeed, "", `m/44'/60'/0'/0/${index}`);

async function checkAppSignatures({ rpc, old, next, address }, chainId, stage, rotated, block) {
  const previous = syntheticSigner(0);
  const replacement = syntheticSigner(1);
  assert.equal(previous.address.toLowerCase(), old.toLowerCase());
  assert.equal(replacement.address.toLowerCase(), next.toLowerCase());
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


async function setup(rpc) {
  const [old, next, recipient] = await rpc("eth_accounts");
  assert.equal(new Set([old, next, recipient]).size, 3);
  const deploy = await submit(rpc, { from: old, data: artifact });
  assert.equal(deploy.status, "0x1");
  assert.ok(deploy.contractAddress);
  return { rpc, old, next, recipient, address: deploy.contractAddress };
}

async function rotate({ rpc, old, next, address }) {
  const receipt = await submit(rpc, { from: old, to: address, data: abi.encodeFunctionData("rotate", [next]) });
  assert.equal(receipt.status, "0x1");
}

async function payment({ rpc, address, recipient }, from) {
  const balance = async () => BigInt(await rpc("eth_getBalance", [recipient, "latest"]));
  const before = await balance();
  const receipt = await submit(rpc, { from, to: address, value: "0x1", data: abi.encodeFunctionData("pay", [recipient]) });
  assert.ok(["0x0", "0x1"].includes(receipt.status));
  const accepted = receipt.status === "0x1";
  assert.equal(await balance() - before, accepted ? 1n : 0n);
  return { accepted, receipt };
}

async function observe(chain, chainId, stage, rotated) {
  const prior = await payment(chain, chain.old);
  const current = await payment(chain, chain.next);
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

const stages = await withChain(async (_, homeRpc) => withChain(async (_, remoteRpc) => {
  const home = await setup(homeRpc);
  const remote = await setup(remoteRpc);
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
  const before = await stage("before", false, false);
  await rotate(home);
  const homeOnly = await stage("home-only", true, false);
  await rotate(remote);
  const both = await stage("both", true, true);
  return [before, homeOnly, both];
}, 6, 31338));
assert.deepEqual(stages.map(stage => [stage.paymentRetirement, stage.migrationRetirement]), [
  ["NOT RETIRED", "NOT RETIRED"], ["NOT RETIRED", "NOT RETIRED"], ["CONFIRMED IN SCOPE", "UNVERIFIED"],
]);
if (appSignatures) {
  assert.deepEqual(stages.map(stage => stage.appSignatureRetirement), ["NOT RETIRED", "NOT RETIRED", "CONFIRMED IN SCOPE"]);
  assert.equal(new Set(stages.flatMap(stage => stage.chains.map(chain => chain.appSignatureEvidence.challenge))).size, 6);
}
console.log(JSON.stringify({ scope: appSignatures ? "synthetic payment and EIP-1271 app-signature; no bridge or cross-chain propagation" : "synthetic payment only; no bridge or cross-chain propagation", stages }, null, 2));
