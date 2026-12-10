import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { BrowserProvider, ContractFactory, Wallet, getBytes, id, keccak256 } from "ethers";
import { RpcError, quantity, withChain } from "../../dist/chain.js";
import { verifyMlDsa65Signature } from "pq-wallet-migration-kit";

const [artifactDir, ...extra] = process.argv.slice(2);
assert.ok(artifactDir && extra.length === 0, "Provide one compiled fixture directory");
const artifact = (name) => JSON.parse(readFileSync(
  `${artifactDir}/PqMigrationFixture.sol/${name}.json`, "utf8"
));
const { privateKey, publicKey } = generateKeyPairSync("ml-dsa-65");
const rawKey = publicKey.export({ format: "raw-public" });
const oldKey = Wallet.createRandom(); // synthetic, never persisted, not a transaction funding key
const context = Buffer.from("WalletMigrationKit/PQ-EVM-v1");
const gasLimit = 15_000_000n;
const magic = "0x1626ba7e";
const invalid = "0xffffffff";
const probe = id("fixture app challenge");
const oldSignature = (digest) => oldKey.signingKey.sign(digest).serialized;
const pqSignature = (digest) => {
  const message = getBytes(digest);
  const signature = sign(null, message, { key: privateKey, context });
  assert.equal(verifyMlDsa65Signature({ publicKey: rawKey, message, signature, context }), true);
  return signature;
};
const deploy = async (name, signer, args) => {
  const a = artifact(name);
  const c = await new ContractFactory(a.abi, a.bytecode.object, signer).deploy(...args, { gasLimit });
  await c.waitForDeployment();
  return c;
};

const report = await withChain(async (_port, rpc) => {
  // All RPC requests use the SDK's loopback-only disposable Anvil
  // wrapper. No caller RPC URL is accepted.
  const provider = new BrowserProvider({ request: ({ method, params }) => rpc(method, params ?? []) });
  const sponsor = await provider.getSigner(0);
  const recipient = await (await provider.getSigner(1)).getAddress();
  const balance = async (a) => BigInt(await rpc("eth_getBalance", [a, "latest"]));
  const codeHash = async (a) => keccak256(await rpc("eth_getCode", [a, "latest"]));
  const verifier = await deploy("FixtureMlDsa65Verifier", sponsor, []);
  const wallet = await deploy("PqMigrationFixture", sponsor, [oldKey.address, await verifier.getAddress()]);
  const address = await wallet.getAddress();
  const denied = async (method, args) => assert.rejects(
    rpc("eth_call", [{
      from: await sponsor.getAddress(), to: address, gas: quantity(gasLimit),
      data: wallet.interface.encodeFunctionData(method, args),
    }, "latest"]),
    (error) => error instanceof RpcError &&
      error.payload === wallet.interface.getError("Unauthorized").selector,
    "expected fixture Unauthorized() revert; other RPC errors are not proof of denial",
  );
  await (await sponsor.sendTransaction({ to: address, value: 1000n })).wait();

  const legacySignature = oldSignature(await wallet.appDigest(probe));
  assert.equal(await wallet.isValidSignature(probe, legacySignature), magic);
  const legacySpend = oldSignature(await wallet.spendDigest(recipient, 100n));
  let paid = await balance(recipient);
  assert.equal((await (await wallet.spend(recipient, 100n, legacySpend, { gasLimit })).wait()).status, 1);
  assert.equal(await balance(recipient), paid + 100n);
  // Also prove the actual new PQ signature is not accepted in legacy mode.
  assert.equal(await wallet.isValidSignature(probe, pqSignature(await wallet.appDigest(probe)), { gasLimit }), invalid);

  const initial = { code: await codeHash(address), balance: await balance(address), nonce: await wallet.nonce() };
  const unauthorized = oldSignature(await wallet.migrationDigest(Buffer.alloc(1952, 7)));
  await denied("migrate", [rawKey, unauthorized]);
  assert.equal((await (await wallet.migrate(rawKey, oldSignature(await wallet.migrationDigest(rawKey)), { gasLimit })).wait()).status, 1);
  assert.equal(await wallet.getAddress(), address);
  assert.equal(await codeHash(address), initial.code);
  assert.equal(await balance(address), initial.balance);
  assert.equal(await wallet.nonce(), initial.nonce);
  assert.equal(await wallet.legacySigner(), "0x0000000000000000000000000000000000000000");
  assert.equal(await wallet.isPq(), true);

  const appDigest = await wallet.appDigest(probe);
  const goodApp = pqSignature(appDigest);
  assert.equal(await wallet.isValidSignature(probe, goodApp, { gasLimit }), magic);
  assert.equal(await wallet.isValidSignature(probe, oldSignature(appDigest), { gasLimit }), invalid);
  assert.equal(await wallet.isValidSignature(id("different app challenge"), goodApp, { gasLimit }), invalid);

  const before = { balance: await balance(address), recipient: await balance(recipient), nonce: await wallet.nonce() };
  const digest = await wallet.spendDigest(recipient, 100n);
  await denied("spend", [recipient, 100n, oldSignature(digest)]);
  // Attempts to reinstate legacy authorization through the migration path fail.
  await denied("migrate", [rawKey, oldSignature(await wallet.migrationDigest(rawKey))]);
  // App signing and spending have different domains, even with the same key.
  await denied("spend", [recipient, 100n, goodApp]);
  const spendSig = pqSignature(digest);
  await denied("spend", [recipient, 101n, spendSig]);
  assert.deepEqual({ balance: await balance(address), recipient: await balance(recipient), nonce: await wallet.nonce() }, before);

  const receipt = await (await wallet.spend(recipient, 100n, spendSig, { gasLimit })).wait();
  assert.equal(receipt.status, 1);
  assert.equal(await balance(recipient), before.recipient + 100n);
  assert.equal(await balance(address), before.balance - 100n);
  assert.equal(await wallet.nonce(), before.nonce + 1n);
  await denied("spend", [recipient, 100n, spendSig]);
  assert.equal(await wallet.nonce(), before.nonce + 1n);
  assert.equal(await balance(recipient), before.recipient + 100n);
  assert.equal(await balance(address), before.balance - 100n);

  // Omitted-transition control in a separate synthetic account.
  const control = await deploy("PqMigrationFixture", sponsor, [oldKey.address, await verifier.getAddress()]);
  const controlAddress = await control.getAddress();
  await (await sponsor.sendTransaction({ to: controlAddress, value: 1000n })).wait();
  paid = await balance(recipient);
  const controlOld = oldSignature(await control.spendDigest(recipient, 100n));
  assert.equal((await (await control.spend(recipient, 100n, controlOld, { gasLimit })).wait()).status, 1);
  assert.equal(await balance(recipient), paid + 100n);
  return {
    schemaVersion: 1,
    scope: "Disposable Anvil Cancun EVM; synthetic fixture; non-ERC-4337 payment",
    verifierUpstreamCommit: "088fee22dcacfc788fbf79bcc1b62daf4f26a5cf",
    nodeVersion: process.version,
    checks: [
      "legacy-app-and-payment-before", "premigration-pq-denied", "misbound-migration-denied",
      "address-code-balance-and-nonce-preserved-at-migration", "legacy-signer-cleared",
      "pq-erc1271-accepted", "legacy-erc1271-denied", "modified-app-message-denied",
      "legacy-payment-denied", "legacy-reentry-denied", "cross-purpose-and-modified-payment-denied",
      "denied-path-state-invariants", "pq-payment-mined", "same-payment-replay-denied",
      "no-migration-control-legacy-payment-mined"
    ],
    formerSigner: {
      testedPaths: ["erc1271", "fixture-payment", "fixture-migration"],
      result: "DENIED IN TESTED FIXTURE",
    },
    pqPaymentTransactionGas: receipt.gasUsed.toString(),
    notTested: ["ERC-4337", "Hegota", "leanSPHINCS", "production-wallet-compatibility",
      "testnet-or-mainnet-deployment", "independent-external-reproduction"],
  };
});
console.log(JSON.stringify(report, null, 2));
