import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { readWorkerInput, runWorker } from "../dist/worker-io.js";

test("synthetic worker input accepts JSON on stdin and rejects oversized or incomplete input", async () => {
  const reader = (chunks) => Readable.from(chunks.map((chunk) => Buffer.from(chunk)));
  assert.deepEqual(await readWorkerInput(reader(['{"v":', '1}'])), {v: 1});
  await assert.rejects(readWorkerInput(reader(["x".repeat(65_536), "x"])), /input too large/i);
  await assert.rejects(readWorkerInput(reader(['{"v":'])), SyntaxError);
  await assert.rejects(runWorker(new URL("./never-started.mjs", import.meta.url),
    new Uint8Array(65_537), [], new AbortController().signal), /input too large/i);
});

test("Foundry config is absolute and independent of PATH", () => {
  const source = 'import { foundryTool } from "./dist/local-tools.js"; console.log(foundryTool("anvil"));';
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
    encoding: "utf8", env: {...process.env, PATH: "", PQKIT_FOUNDRY_BIN: "/trusted/foundry/bin"},
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "/trusted/foundry/bin/anvil");
  const invalid = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
    encoding: "utf8", env: {...process.env, PATH: "", PQKIT_FOUNDRY_BIN: "relative/path"},
  });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /must be an absolute directory/);
});
