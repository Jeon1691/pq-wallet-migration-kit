import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Interface } from "ethers";
import { submit, withChain } from "../../dist/chain.js";
import { foundryTool } from "../../dist/local-tools.js";
import { evaluateAuthorityCoverage } from "../../dist/sdk.js";

const root = fileURLToPath(new URL("../../fixtures/reference", import.meta.url));
const artifact = execFileSync(foundryTool("forge"), [
  "inspect", "--offline", "--root", root, "ScopedPayment", "bytecode",
], { encoding: "utf8", timeout: 60_000 }).trim();
const abi = new Interface(["function rotate(address)", "function pay(address)"]);
const binding = { role: "former-owner", action: "transfer-one-wei", domain: "payment" };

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

async function observe(chain, chainId, rotated) {
  const prior = await payment(chain, chain.old);
  const current = await payment(chain, chain.next);
  assert.equal(current.accepted, rotated, "new-key control");
  const report = evaluateAuthorityCoverage({
    accountRef: `eip155:${chainId}:${chain.address}`,
    credentialRef: chain.old,
    snapshotRef: `eip155:${chainId}:${prior.receipt.blockHash}`,
    inventory: { status: "enumerated", evidenceRef: "ScopedPayment.sol:pay", bindings: [binding] },
    checks: [{
      ...binding, expected: rotated ? "deny" : "allow", observed: prior.accepted ? "allow" : "deny",
      evidenceRef: `eip155:${chainId}:${prior.receipt.transactionHash}`,
    }],
  });
  assert.equal(report.checks[0].verdict, "PASS");
  assert.equal(report.migrationRetirement, rotated ? "UNVERIFIED" : "NOT RETIRED");
  return report;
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
    const chains = [await observe(home, 31337, homeRotated), await observe(remote, 31338, remoteRotated)];
    const paymentVerdicts = chains.map(chain => chain.authorityDomains.find(row => row.domain === "payment").retirement);
    assert.deepEqual(paymentVerdicts, [homeRotated, remoteRotated].map(value => value ? "CONFIRMED IN SCOPE" : "NOT RETIRED"));
    return { name, chains, paymentRetirement: aggregate(paymentVerdicts),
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
console.log(JSON.stringify({ scope: "synthetic payment only; no bridge or cross-chain propagation", stages }, null, 2));
