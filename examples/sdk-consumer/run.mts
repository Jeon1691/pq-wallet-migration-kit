import {
  ADAPTER_CONTRACT_VERSION,
  verifyLocalMigration,
  type LocalMigrationOptions,
  type LocalMigrationReport,
} from "pq-wallet-migration-kit";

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
