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

export function routingRows(root: string, proposed?: string) {
  const path = resolve(root, "Job Context/Candidate/role-routing.local.md");
  const routing = proposed ?? (existsSync(path) ? readFileSync(path, "utf8") : undefined);
  return routing?.split(/\r?\n/).filter(line => line.trim().startsWith("|"))
    .map(line => line.split("|").slice(1).map(cell => cell.trim()));
}

export function roleFolder(rows: string[][], roleId: string) {
  const matches = rows.filter(row => row[0] === roleId);
  const path = matches[0]?.[1];
  if (!roleId || matches.length !== 1 || !/^yes$/i.test(matches[0][2]) ||
      !/^Role Profiles\/[^/\\:]+$/.test(path) || /[. ]$/.test(path) ||
      rows.some(row => row !== matches[0] && row[1]?.toLowerCase() === path.toLowerCase() && /^yes$/i.test(row[2])))
    throw new Error("Select one enabled role from the private routing table.");
  return "Job Context/Candidate/" + path + "/Documents";
}

const marker = "Approved CV SHA-256: ";
function localFile(root: string, folder: string, name: string) {
  if (!/^[^/\\:|\r\n]+\.(pdf|docx|txt)$/i.test(name) || name.trim() !== name)
    throw new Error("Invalid approved CV filename.");
  const path = folder + "/" + name;
  if (relative(realpathSync(root), realpathSync(resolve(root, path))) !== relative(root, resolve(root, path)))
    throw new Error("The selected role CV points outside its document folder.");
  return path;
}

/** Render the complete current set into the existing response journal proposal. */
export function registerCvs(root: string, index: string, content: string, documents: UploadDocument[], routing?: string) {
  if (!Array.isArray(documents) || !documents.length) throw new Error("Designate the current inspected CVs.");
  const rows = routingRows(root, routing) ?? [];
  const lines = documents.map(doc => {
    const folder = roleFolder(rows, doc.roleId);
    if (index !== folder + "/README.local.md") throw new Error("Wrong role document index.");
    for (const path of [doc.path, doc.originalPath]) {
      if (path !== localFile(root, folder, path.split("/").at(-1)!)) throw new Error("Wrong role CV path.");
    }
    inspectUploadDocument(root, doc);
    return marker + doc.sha256 + " | " + doc.path.split("/").at(-1);
  });
  if (new Set(documents.map(d => d.sha256)).size !== lines.length) throw new Error("Duplicate CV version.");
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  return content.split(/\r?\n/).filter(line => !line.startsWith(marker.trimEnd())).join(eol).trimEnd()
    + eol + lines.join(eol) + eol;
}

export function approvedCvs(root: string, roleId: string) {
  const rows = routingRows(root);
  if (!rows) return;
  const folder = roleFolder(rows, roleId);
  const index = resolve(root, folder, "README.local.md");
  const lines = existsSync(index) ? readFileSync(index, "utf8").split(/\r?\n/) : [];
  const approvals = lines.filter(line => line.startsWith(marker.trimEnd()));
  if (!approvals.length && rows.filter(row => /^yes$/i.test(row[2])).length === 1) return;
  return approvals.map(line => {
    const match = /^Approved CV SHA-256: ([a-f0-9]{64}) \| (.+)$/.exec(line);
    if (!match) throw new Error("Repair the approved CV index.");
    return { sha256: match[1], folder, name: match[2] };
  });
}

export function assertRoleCv(root: string, roleId: string, sha256: string) {
  const all = approvedCvs(root, roleId);
  if (!all) return;
  const matches = all.filter(cv => cv.sha256 === sha256.toLowerCase());
  if (matches.length !== 1) throw new Error("Verify the approved CV for the selected role before continuing.");
  const path = localFile(root, matches[0].folder, matches[0].name);
  if (createHash("sha256").update(readFileSync(resolve(root, path))).digest("hex") !== matches[0].sha256)
    throw new Error("The selected role CV changed.");
  return path;
}
