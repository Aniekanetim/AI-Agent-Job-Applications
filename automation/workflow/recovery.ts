import { existsSync } from "node:fs";
import { resolve } from "node:path";

export function requireRecoveredWorkspace(root: string) {
  if (existsSync(resolve(root, ".local/recovery-required.json"))) throw new Error("Workspace recovery pending. Follow automation/backup/README.md before live work.");
}
