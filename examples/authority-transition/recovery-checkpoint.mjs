// Strict, example-only checkpoint policy. The checkpoint is untrusted input;
// the RPC, configured chain IDs/accounts, and intended owners are test anchors.
import { Interface } from "ethers";

const abi = new Interface(["function owner() view returns (address)"]);
const fields = ["chainId", "account", "blockNumber", "blockHash", "owner"];
const address = /^0x[0-9a-f]{40}$/;
const hash = /^0x[0-9a-f]{64}$/;
const quantity = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;

function validRow(row) {
  return row && Number.isSafeInteger(row.chainId) && row.chainId > 0
    && [row.account, row.owner, row.blockHash, row.blockNumber].every(x => typeof x === "string")
    && address.test(row.account) && address.test(row.owner)
    && hash.test(row.blockHash) && quantity.test(row.blockNumber);
}

export async function readFinalizedCheckpoint(chains) {
  return Promise.all(chains.map(async ({rpc, chainId, account}) => {
    if (BigInt(await rpc("eth_chainId")) !== BigInt(chainId)) throw new Error("Unexpected chain");
    const block = await rpc("eth_getBlockByNumber", ["finalized", false]);
    if (!block || typeof block.number !== "string" || typeof block.hash !== "string"
      || !quantity.test(block.number) || !hash.test(block.hash)) throw new Error("Missing finalized anchor");
    const tag = {blockHash: block.hash, requireCanonical: true};
    const query = {to: account, data: abi.encodeFunctionData("owner")};
    const [owner] = abi.decodeFunctionResult("owner", await rpc("eth_call", [query, tag]));
    const canonical = await rpc("eth_getBlockByNumber", [block.number, false]);
    const finalized = await rpc("eth_getBlockByNumber", ["finalized", false]);
    if (canonical?.hash !== block.hash || finalized?.hash !== block.hash) throw new Error("Anchor changed");
    const row = {chainId, account: account.toLowerCase(), blockNumber: block.number, blockHash: block.hash, owner: owner.toLowerCase()};
    if (!validRow(row)) throw new Error("Invalid finalized anchor");
    return row;
  }));
}

export async function assessRecoveryCheckpoint(chains, restored) {
  // This check can establish freshness for human review, never authorize a restore
  // or rule out former-credential recovery paths.
  const report = evidence => ({
    evidence, reviewEligible: evidence === "matches-finalized",
    automaticResume: false, recoveryRetirement: "UNVERIFIED",
  });
  if (restored == null) return report("missing");
  if (!Array.isArray(restored) || restored.length !== chains.length || !restored.every(validRow)
    || new Set(restored.map(row => row.chainId)).size !== chains.length) return report("invalid");
  let observed;
  try {
    observed = await readFinalizedCheckpoint(chains);
  } catch {
    return report("live-anchor-unavailable");
  }
  if (observed.some((row, i) => row.owner !== chains[i].intendedOwner.toLowerCase())) {
    return report("rotation-not-observed");
  }
  const match = observed.every(row => {
    const candidate = restored.find(item => item.chainId === row.chainId);
    return candidate && fields.every(field => candidate[field] === row[field]);
  });
  return report(match ? "matches-finalized" : "stale-or-mismatched");
}
