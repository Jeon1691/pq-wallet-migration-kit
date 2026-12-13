import type { Status } from "./verdict.js";

const authorityDomains = ["payment", "app-signature", "redelegation", "recovery"] as const;
export type AuthorityDomain = (typeof authorityDomains)[number];
export type AuthorityRetirement = "NOT RETIRED" | "UNVERIFIED" | "CONFIRMED IN SCOPE";
/** Assign a domain explicitly; an action name alone does not establish its authority scope. */
export type AuthorityBinding = Readonly<{ role: string; action: string; domain?: AuthorityDomain }>;
export type AuthorityDomainReport = Readonly<{
  domain: AuthorityDomain;
  retirement: AuthorityRetirement;
  observedAllowCount: number;
  observedDenyCount: number;
}>;
export type AuthorityDecision = "allow" | "deny";
export type AuthorityCheck = AuthorityBinding & Readonly<{
  expected: AuthorityDecision;
  observed: AuthorityDecision | "not-tested" | "error";
  evidenceRef?: string;
}>;
export type AuthorityInventory =
  | Readonly<{ status: "not-enumerated" }>
  | Readonly<{ status: "enumerated"; evidenceRef: string; bindings: readonly AuthorityBinding[] }>;
export type AuthorityCoverageInput = Readonly<{
  accountRef: string;
  credentialRef: string;
  snapshotRef: string;
  checks: readonly AuthorityCheck[];
  inventory: AuthorityInventory;
}>;
export type AuthorityCoverageReport = Readonly<{
  schemaVersion: 1;
  accountRef: string;
  credentialRef: string;
  snapshotRef: string;
  checks: readonly (AuthorityCheck & { verdict: Status })[];
  coverage: {
    status: "complete" | "partial";
    inventoryCount: number | null;
    inventoryEvidenceRef: string | null;
    missingBindings: readonly AuthorityBinding[];
  };
  /** Legacy verdict for the declared inventory, which can be narrower than the four domains. */
  retirement: AuthorityRetirement;
  authorityDomains: readonly AuthorityDomainReport[];
  /** Strict verdict across the four domains for this former credential and snapshot only. */
  migrationRetirement: AuthorityRetirement;
}>;

function ref(value: string | undefined, label: string): string {
  if (typeof value !== "string" || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError("Invalid " + label);
  }
  return value;
}
function key(binding: AuthorityBinding) {
  return JSON.stringify([ref(binding?.role, "role"), ref(binding?.action, "action")]);
}
const decided = (value: unknown): value is AuthorityDecision => value === "allow" || value === "deny";

function domainOf(binding: AuthorityBinding): AuthorityDomain | undefined {
  const {domain} = binding;
  if (domain !== undefined && !authorityDomains.includes(domain)) throw new TypeError("Invalid authority domain");
  return domain;
}

function inventoryBindings(inventory: AuthorityInventory) {
  const required = new Map<string, AuthorityBinding>();
  let evidenceRef: string | null = null;
  if (inventory.status === "enumerated") {
    evidenceRef = ref(inventory.evidenceRef, "inventory evidence reference");
    if (!Array.isArray(inventory.bindings)) throw new TypeError("Expected inventoried bindings");
    for (const binding of inventory.bindings) {
      const id = key(binding);
      if (required.has(id)) throw new TypeError("Duplicate inventoried binding");
      const domain = domainOf(binding);
      required.set(id, { role:binding.role, action:binding.action, ...(domain === undefined ? {} : {domain}) });
    }
  }
  return { required, evidenceRef };
}
function authorityVerdict(expected: AuthorityDecision, observed: AuthorityCheck["observed"]): Status {
  if (observed === "error") return "ERROR";
  if (observed === "not-tested") return "NOT TESTED";
  return observed === expected ? "PASS" : "FAIL";
}

function effectiveDomain(check: AuthorityCheck, binding: AuthorityBinding | undefined) {
  const domain = domainOf(check);
  if (binding?.domain !== undefined && domain !== undefined && binding.domain !== domain) {
    throw new TypeError("Authority domain conflicts with inventory");
  }
  return binding?.domain ?? domain;
}

function assessDomains(
  rows: AuthorityCoverageReport["checks"],
  required: readonly AuthorityBinding[],
  missing: readonly AuthorityBinding[],
  enumerated: boolean,
): AuthorityDomainReport[] {
  // An unclassified inventoried binding could belong to any domain.
  const classifiedInventory = enumerated && required.every(binding => binding.domain !== undefined);
  return authorityDomains.map(domain => {
    const observedAllowCount = rows.filter(row => row.domain === domain && row.observed === "allow").length;
    const observedDenyCount = rows.filter(row => row.domain === domain && row.observed === "deny").length;
    const complete = classifiedInventory
      && required.some(binding => binding.domain === domain)
      && !missing.some(binding => binding.domain === domain);
    let retirement: AuthorityRetirement = "UNVERIFIED";
    if (observedAllowCount > 0) retirement = "NOT RETIRED";
    else if (complete) retirement = "CONFIRMED IN SCOPE";
    return {domain,retirement,observedAllowCount,observedDenyCount};
  });
}

/** Evaluates one declared scope and snapshot; it does not fetch or attest evidence. */
export function evaluateAuthorityCoverage(input: AuthorityCoverageInput): AuthorityCoverageReport {
  const { accountRef, credentialRef, snapshotRef, checks, inventory } = input;
  ref(accountRef,"account reference");
  ref(credentialRef,"credential reference");
  ref(snapshotRef,"snapshot reference");
  if (!Array.isArray(checks)) throw new TypeError("Expected authority checks");
  if (inventory?.status !== "enumerated" && inventory?.status !== "not-enumerated") {
    throw new TypeError("Invalid inventory status");
  }
  const { required, evidenceRef: inventoryEvidenceRef } = inventoryBindings(inventory);
  const seen = new Set<string>();
  const missing = new Map(required);
  const rows = checks.map((check: AuthorityCheck) => {
    const id = key(check);
    if (seen.has(id)) throw new TypeError("Duplicate authority check");
    if (inventory.status === "enumerated" && !required.has(id)) {
      throw new TypeError("Authority check outside the declared inventory");
    }
    seen.add(id);
    const {role,action,expected,observed,evidenceRef} = check;
    const domain = effectiveDomain(check,required.get(id));
    if (!decided(expected)) throw new TypeError("Invalid expected authority decision");
    const hasObservation = decided(observed);
    if (!hasObservation && observed !== "not-tested" && observed !== "error") {
      throw new TypeError("Invalid authority observation");
    }
    if (hasObservation || evidenceRef !== undefined) ref(evidenceRef,"observation evidence reference");
    if (hasObservation) missing.delete(id);
    const verdict = authorityVerdict(expected, observed);
    return {role,action,expected,observed,...(domain === undefined ? {} : {domain}),...(evidenceRef === undefined ? {} : {evidenceRef}),verdict};
  });
  const complete = inventory.status === "enumerated" && missing.size === 0;
  let retirement: AuthorityCoverageReport["retirement"] = complete ? "CONFIRMED IN SCOPE" : "UNVERIFIED";
  if (rows.some(check => check.observed === "allow")) retirement = "NOT RETIRED";
  const missingBindings = [...missing.values()];
  const domainReports = assessDomains(rows,[...required.values()],missingBindings,inventory.status === "enumerated");
  let migrationRetirement: AuthorityRetirement = "UNVERIFIED";
  if (retirement === "NOT RETIRED") migrationRetirement = retirement;
  else if (domainReports.every(report => report.retirement === "CONFIRMED IN SCOPE")) {
    migrationRetirement = "CONFIRMED IN SCOPE";
  }
  return {
    schemaVersion:1,accountRef,credentialRef,snapshotRef,checks:rows,
    coverage:{status:complete ? "complete" : "partial",
      inventoryCount:inventory.status === "enumerated" ? required.size : null,
      inventoryEvidenceRef,missingBindings},
    retirement,authorityDomains:domainReports,migrationRetirement,
  };
}
