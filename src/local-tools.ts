import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

type FoundryTool = "anvil" | "cast" | "forge";

/** Resolve a trusted, operator-configured Foundry installation without searching PATH. */
export function foundryTool(tool: FoundryTool): string {
  const root = process.env.PQKIT_FOUNDRY_BIN ?? join(homedir(), ".foundry", "bin");
  if (!isAbsolute(root)) throw new Error("PQKIT_FOUNDRY_BIN must be an absolute directory");
  return join(root, tool);
}
