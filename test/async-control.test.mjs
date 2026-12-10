import assert from "node:assert/strict";
import { test } from "node:test";
import { mapSerial, pollUntil } from "../dist/async-control.js";

test("transaction probes never overlap and preserve input order", async () => {
  const events = [];
  assert.deepEqual(await mapSerial([1, 2], async (value) => {
    events.push("start" + value);
    await Promise.resolve();
    events.push("end" + value);
    return value * 2;
  }), [2, 4]);
  assert.deepEqual(events, ["start1", "end1", "start2", "end2"]);
});

test("receipt polling stops after the success or exactly at the limit", async () => {
  let calls = 0;
  assert.equal(await pollUntil(async () => (++calls === 2 ? "receipt" : null), 3, 1), "receipt");
  assert.equal(calls, 2);
  calls = 0;
  assert.equal(await pollUntil(async () => { calls++; return null; }, 3, 1), null);
  assert.equal(calls, 3);
});
