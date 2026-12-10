/** Private draft contract for local, synthetic accounts only. */
export const ADAPTER_CONTRACT_VERSION = 1 as const;
export type RecoverySetup = Readonly<{ account: string; device: string; helper: string; generation?: "1" }>;
export type RestoreRequest = Readonly<{
  backup: Uint8Array; successor: string; port: number; signal: AbortSignal;
  expectedGeneration: "0" | "1";
}>;
export type PaymentRequest = Readonly<{
  account: string; signer: string; recipient: string; amount: string;
  port: number; signal: AbortSignal;
}>;
export interface WalletAdapter {
  readonly id: string;
  readonly contractVersion: typeof ADAPTER_CONTRACT_VERSION;
  exportBackup(setup: RecoverySetup): Promise<Uint8Array>;
  /** Return submitted hashes in order, including any confirmed rejected approval. */
  restore(request: RestoreRequest): Promise<readonly string[]>;
  /** Return the submitted hash. Never return a safety verdict. */
  submitPayment(request: PaymentRequest): Promise<string>;
}
