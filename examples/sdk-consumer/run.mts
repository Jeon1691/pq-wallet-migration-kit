import { generateKeyPairSync, sign } from "node:crypto";
import {
  ADAPTER_CONTRACT_VERSION,
  verifyLocalMigration,
  verifyMlDsa65Signature,
  type LocalMigrationOptions,
  type LocalMigrationReport,
} from "pq-wallet-migration-kit";

// Smoke-check that the packed SDK exposes the independent off-chain verifier.
const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
const message = Buffer.from("synthetic SDK consumer fixture");
const verification = {
  publicKey: publicKey.export({ format: "raw-public" }),
  message,
  signature: sign(null, message, privateKey),
};
if (!verifyMlDsa65Signature(verification) ||
    verifyMlDsa65Signature({ ...verification, message: Buffer.from("different bytes") })) {
  throw new Error("Unexpected ML-DSA-65 verification result");
}

const mode = process.argv[2] ?? "normal";
const options: LocalMigrationOptions = { adapter: "independent" };
if (mode === "omit-retirement") options.control = mode;
if (mode === "reject-recovery") options.control = mode;

const report: LocalMigrationReport = await verifyLocalMigration(options);
if (report.adapter.contractVersion !== ADAPTER_CONTRACT_VERSION) {
  throw new Error("Unexpected adapter contract version");
}
console.log(JSON.stringify(report));
process.exitCode = report.exitCode;
