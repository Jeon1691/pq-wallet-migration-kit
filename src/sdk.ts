import { ADAPTER_CONTRACT_VERSION, type WalletAdapter } from "./adapter.js";
import { independentAdapter, referenceAdapter } from "./adapters.js";
import { verifyReference, type Control } from "./core.js";

export { ADAPTER_CONTRACT_VERSION } from "./adapter.js";
export type { PaymentRequest, RecoverySetup, RestoreRequest, WalletAdapter } from "./adapter.js";
export type { Case, Status } from "./verdict.js";

export type LocalMigrationOptions = {
  adapter?: "reference" | "independent" | WalletAdapter;
  control?: Exclude<Control, null>;
  secondRestore?: boolean;
};

export type LocalMigrationReport = Awaited<ReturnType<typeof verifyReference>>;

function selectAdapter(input: LocalMigrationOptions["adapter"]): WalletAdapter {
  if (input === undefined || input === "reference") return referenceAdapter;
  if (input === "independent") return independentAdapter;
  if (!input || typeof input !== "object" ||
      typeof input.id !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(input.id) ||
      input.contractVersion !== ADAPTER_CONTRACT_VERSION ||
      typeof input.exportBackup !== "function" ||
      typeof input.restore !== "function" ||
      typeof input.submitPayment !== "function") {
    throw new TypeError("Invalid local wallet adapter or contract version");
  }
  return input;
}

/** Runs the synthetic reference scenario on a newly spawned loopback chain.
 * Pass only trusted local fixture adapters, never product backups or keys.
 * Invalid configuration rejects; missing runtime evidence returns report exitCode 2.
 */
export async function verifyLocalMigration(options: LocalMigrationOptions = {}): Promise<LocalMigrationReport> {
  if (!options || typeof options !== "object" ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(options)) ||
      Reflect.ownKeys(options).some(key => key !== "adapter" && key !== "control" && key !== "secondRestore")) {
    throw new TypeError("Expected local migration options: adapter, control and secondRestore only");
  }
  const { control, adapter, secondRestore } = options;
  if (secondRestore !== undefined && typeof secondRestore !== "boolean") throw new TypeError("Invalid secondRestore option");
  if (control !== undefined && control !== "omit-retirement" && control !== "reject-recovery" && control !== "stale-second-backup") {
    throw new TypeError("Unsupported local migration control");
  }
  if (secondRestore && ((adapter !== undefined && typeof adapter !== "string") ||
      (control !== undefined && control !== "stale-second-backup"))) {
    throw new TypeError("Second restore requires a bundled adapter and its own control");
  }
  if (!secondRestore && control === "stale-second-backup") throw new TypeError("Stale backup control requires second restore");
  return verifyReference(control ?? null, selectAdapter(adapter), secondRestore ?? false);
}

export { evaluateAuthorityCoverage } from "./authority-report.js";
export type {
  AuthorityBinding, AuthorityCheck, AuthorityCoverageInput,
  AuthorityCoverageReport, AuthorityDecision, AuthorityDomain,
  AuthorityDomainReport, AuthorityInventory, AuthorityRetirement,
} from "./authority-report.js";

export { verifyMlDsa65Signature, type MlDsa65VerificationInput } from "./pq-signature.js";
