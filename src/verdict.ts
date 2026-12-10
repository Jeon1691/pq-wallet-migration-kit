export type Status = "PASS" | "FAIL" | "NOT TESTED" | "ERROR";
export type Case = {id: string; status: Status; reason: string; observed?: Record<string, unknown>};
export const mark = (id:string,status:Status,reason:string,observed?:Record<string,unknown>):Case =>
  ({id,status,reason,...(observed&&{observed})});
export function finishCases(cases:Case[], extraRequired: readonly string[] = []) {
  const required=["CTRL-01","MIG-01","MIG-02",...extraRequired];
  for (const id of required) if (!cases.some(x=>x.id===id)) cases.push(mark(id,"NOT TESTED","Not reached; see prior case or harness error"));
  for (const id of ["REDELEGATE","APP-SIGN","RECOVERY-REENROLL"]) if (!cases.some(x=>x.id===id)) cases.push(mark(id,"NOT TESTED","Outside local v0.1 conformance scope"));
  if (cases.some(x => x.status === "ERROR")) return 2;
  if (cases.some(x => x.status === "FAIL")) return 1;
  return required.every(id => cases.some(x => x.id === id && x.status === "PASS")) ? 0 : 2;
}
