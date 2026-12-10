import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const maxWorkerBytes = 65_536;

/** Give a fresh node process bounded input without exposing any file path or backup bytes in argv. */
export async function runWorker(worker: URL, input: Uint8Array, args: string[], signal: AbortSignal): Promise<unknown> {
  if (input.byteLength > maxWorkerBytes) throw new Error("Synthetic worker input too large");
  const cwd = await mkdtemp(join(tmpdir(), "pqkit-worker-"));
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const child = execFile(process.execPath, [fileURLToPath(worker), ...args], {
        cwd, env: { HOME: cwd, TMPDIR: cwd }, timeout: 15_000, signal, maxBuffer: maxWorkerBytes,
      }, (error, stdout) => {
        if (error) { reject(new Error("Synthetic worker failed")); return; }
        try { resolve(JSON.parse(stdout) as unknown); }
        catch { reject(new Error("Invalid synthetic worker output")); }
      });
      const stdin = child.stdin;
      if (!stdin) { child.kill(); reject(new Error("Synthetic worker stdin unavailable")); return; }
      // If the child exits early, execFile's callback reports the failure without its private input or output.
      stdin.on("error", () => { child.kill(); });
      stdin.end(input);
    });
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

export async function readWorkerInput(input: AsyncIterable<Buffer> = process.stdin): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of input) {
    size += chunk.byteLength;
    if (size > maxWorkerBytes) throw new Error("Synthetic worker input too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString("utf8")) as unknown;
}
