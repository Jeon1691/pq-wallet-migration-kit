import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as sdk from "pq-wallet-migration-kit";

const decode = (hex) => {
  assert.match(hex, /^(?:[a-f\d]{2})*$/i);
  return Buffer.from(hex, "hex");
};
const fixture = JSON.parse(readFileSync(new URL("./fixtures/nist-ml-dsa-65/sigver.json", import.meta.url)));
const verify = (input) => {
  assert.equal(typeof sdk.verifyMlDsa65Signature, "function");
  return sdk.verifyMlDsa65Signature(input);
};

test("matches every NIST ACVP ML-DSA-65 pure external verification vector in group 3", () => {
  assert.equal(fixture.tgId, 3);
  assert.deepEqual(fixture.tests.map((row) => row.tcId), Array.from({length: 15}, (_, i) => 31 + i));
  assert.equal(fixture.tests.filter((row) => row.testPassed === true).length, 3);
  for (const t of fixture.tests) {
    assert.equal(verify({
      publicKey: decode(t.pk), message: decode(t.message), context: decode(t.context),
      signature: decode(t.signature),
    }), t.testPassed, "ACVP case " + t.tcId);
  }
});

test("rejects changes to message, key, signature and context", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
  const other = generateKeyPairSync("ml-dsa-65");
  const message = Buffer.from("synthetic wallet migration evidence");
  const context = Buffer.from("local-proof-v1");
  const signature = sign(null, message, {key: privateKey, context});
  const valid = { publicKey: publicKey.export({format: "raw-public"}), message, signature, context };
  assert.equal(verify(valid), true);
  const altered = Buffer.from(signature);
  altered[0] ^= 1;
  for (const changed of [
    { message: Buffer.from("different fixture message") },
    { publicKey: other.publicKey.export({format: "raw-public"}) },
    { signature: altered },
    { context: Buffer.from("local-proof-v2") },
    { context: undefined },
  ]) assert.equal(verify({...valid, ...changed}), false);
  const empty = sign(null, message, privateKey);
  assert.equal(verify({...valid, signature: empty, context: undefined}), true);
});

test("rejects wrong byte lengths and non-byte input without falling back to another algorithm", () => {
  const t = fixture.tests.find((row) => row.testPassed);
  const valid = {publicKey: decode(t.pk), message: decode(t.message),
    context: decode(t.context), signature: decode(t.signature)};
  assert.equal(verify({...valid, publicKey: valid.publicKey.subarray(1)}), false);
  assert.equal(verify({...valid, signature: valid.signature.subarray(1)}), false);
  assert.equal(verify({...valid, context: Buffer.alloc(256)}), false);
  assert.throws(() => verify({...valid, message: t.message}), TypeError);
  assert.throws(() => verify({...valid, algorithm: "ecdsa"}), TypeError);
  assert.throws(() => verify({...valid, context: null}), TypeError);
});
