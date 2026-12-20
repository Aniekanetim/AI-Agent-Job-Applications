import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { resolve, relative, isAbsolute, extname } from "node:path";
import { createHash } from "node:crypto";

export interface UploadDocument {
  roleId: string;
  path: string;
  version: string;
  sha256: string;
  originalPath: string;
  originalSha256: string;
  derivation: "original" | "formatConversion" | "factualTailoring";
  inspectedEvidenceReference: string;
}
/** Check the selected actual bytes, not a filename or a claim that conversion succeeded. */
export function inspectUploadDocument(root: string, document: UploadDocument,
  requirements?: { extensions: string[]; maximumBytes?: number }, options: { allowExternalStorage?: boolean } = {}) {
  if (!document.roleId?.trim() || !document.version?.trim() || !document.inspectedEvidenceReference?.trim() ||
    !["original", "formatConversion", "factualTailoring"].includes(document.derivation)) throw new Error("Select a versioned, inspected upload document for this role.");
  const checked = (name: string, expected: string) => {
    const path = realpathSync(resolve(root, name));
    const rel = relative(realpathSync(root), path);
    if (!options.allowExternalStorage && (rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || isAbsolute(rel))) throw new Error("An external secure document path needs the user's existing storage instruction.");
    if (!/^[a-f0-9]{64}$/.test(expected) || createHash("sha256").update(readFileSync(path)).digest("hex") !== expected) throw new Error("Document bytes differ from the saved version; preserve and investigate them.");
    return path;
  };
  const original = checked(document.originalPath, document.originalSha256);
  const path = checked(document.path, document.sha256);
  if (document.derivation === "original" && document.sha256 !== document.originalSha256) throw new Error("A changed CV needs a recorded derivation; it is not the original document.");
  if (document.derivation !== "original" && path === original) throw new Error("A derived CV must preserve the original at a different path.");
  const extension = extname(path).toLowerCase();
  if (![".pdf", ".docx", ".txt"].includes(extension)) throw new Error("The designated upload format needs an explicit supported document procedure.");
  if (requirements && !requirements.extensions.map(value => value.toLowerCase()).includes(extension)) throw new Error("The observed portal does not accept this document format.");
  const bytes = statSync(path).size;
  const content = readFileSync(path);
  if ((extension === ".pdf" && content.subarray(0, 5).toString() !== "%PDF-") ||
    (extension === ".docx" && (content.subarray(0, 2).toString() !== "PK" || !content.includes(Buffer.from("[Content_Types].xml"))))) throw new Error("The document's bytes do not match its filename format; inspect the actual conversion.");
  if (!bytes || (requirements?.maximumBytes !== undefined && bytes > requirements.maximumBytes)) throw new Error("Document size does not satisfy the observed portal requirements.");
  return { roleId: document.roleId, path: document.path, version: document.version, sha256: document.sha256,
    format: extension, bytes, portalCompatibility: requirements ? "checkedAgainstObservedRequirements" : "requiresPortalCheck" };
}

/** A portal filename cannot establish the role or version. Check the approved local bytes.
 * The browser workflow separately verifies which attachment the form actually selected. */
export function assertRoleCv(root: string, roleId: string, sha256: string) {
  const candidate = resolve(root, "Job Context/Candidate");
  const routing = resolve(candidate, "role-routing.local.md");
  if (!existsSync(routing)) return; // Legacy workflows without a private routing table.
  const rows = readFileSync(routing, "utf8").split(/\r?\n/)
    .filter(line => line.trim().startsWith("|"))
    .map(line => line.split("|").slice(1).map(cell => cell.trim()));
  const matches = rows.filter(row => row[0] === roleId);
  if (matches.length !== 1 || !/^yes$/i.test(matches[0][2]) ||
      /[.: ]$/.test(matches[0][1]) || matches[0][1].includes(":") ||
      !/^Role Profiles\/[^/\\]+$/.test(matches[0][1]) || !/^[a-f0-9]{64}$/i.test(sha256)) {
    throw new Error("Select one enabled role from the private routing table.");
  }
  const folder = resolve(candidate, matches[0][1], "Documents");
  const index = resolve(folder, "README.local.md");
  const lines = existsSync(index) ? readFileSync(index, "utf8").split(/\r?\n/) : [];
  const approvals = lines.filter(line => line.startsWith("Approved CV SHA-256:"));
  // Preserve legacy single-profile indexes until first designation or role expansion.
  if (!approvals.length && rows.filter(row => /^yes$/i.test(row[2])).length === 1) return;
  const prefix = "Approved CV SHA-256: " + sha256.toLowerCase() + " | ";
  const names = approvals.filter(line => line.startsWith(prefix)).map(line => line.slice(prefix.length).trim());
  if (names.length !== 1 || !/^[^/\\:]+\.(pdf|docx|txt)$/i.test(names[0])) {
    throw new Error("Verify the approved CV for the selected role before continuing.");
  }
  const file = realpathSync(resolve(folder, names[0]));
  if (relative(realpathSync(root), file) !== relative(root, resolve(folder, names[0])) ||
      createHash("sha256").update(readFileSync(file)).digest("hex") !== sha256.toLowerCase()) {
    throw new Error("The selected role CV changed or points outside its document folder.");
  }
}
