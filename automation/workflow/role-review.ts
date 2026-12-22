import { approvedCvs, assertRoleCv, routingRows, roleFolder } from "../onboarding/documents.js";
import { readEvidence, type FileEvidence } from "../email/evidence.js";
import type { ApplicationTask } from "./application-state.js";

export interface RoleReview {
  manualRole?: string;
  listing: FileEvidence; // private JSON with taskId and observed responsibilities
  duties: { quote: string; roleId: string; signal: string }[];
  tieBreak?: { roleId: string; rule: string };
}

function chooseRole(root: string, task: ApplicationTask, rows: string[][]) {
  const review = task.roleReview;
  if (review?.manualRole && task.originalIntake === "To Do" && task.ticket) {
    roleFolder(rows, review.manualRole);
    const lines = readEvidence(root, task.ticket).toString().split(/\r?\n/);
    if (lines.includes("Selected role: " + review.manualRole)) return review.manualRole;
    throw new Error("Verify the explicit manual role against the ticket.");
  }
  if (!review?.duties?.length) throw new Error("Review the vacancy duties against enabled roles.");
  const listing = JSON.parse(readEvidence(root, review.listing).toString());
  if (listing.taskId !== task.taskId || typeof listing.responsibilities !== "string")
    throw new Error("Use this task's observed responsibilities.");
  const seen = new Set<string>(), scores = new Map<string, number>();
  for (const { roleId, quote, signal } of review.duties) {
    roleFolder(rows, roleId);
    const row = rows.find(r => r[0] === roleId)!;
    if (!quote?.trim() || !listing.responsibilities.includes(quote) || seen.has(quote.trim()) ||
        !signal?.trim() || !row[3]?.split(/[,;]/).some(s => s.trim() === signal && signal !== "Not supplied"))
      throw new Error("Verify distinct duties and saved role signals.");
    seen.add(quote.trim());
    scores.set(roleId, (scores.get(roleId) ?? 0) + 1);
  }
  const best = Math.max(...scores.values());
  const winners = [...scores.keys()].filter(id => scores.get(id) === best);
  if (winners.length === 1) return winners[0];
  const tie = review.tieBreak;
  if (!tie?.rule?.trim() || !winners.includes(tie.roleId) || tie.rule === "Not supplied" ||
      rows.find(r => r[0] === tie.roleId)?.[4] !== tie.rule)
    throw new Error("Resolve overlapping duties using the saved ranking.");
  return tie.roleId;
}

/** Pure preparation only. Caller owns the task and must recheck the live draft. */
export function reconcileRoleCv(root: string, task: ApplicationTask, attachmentHash?: string) {
  if (!["working", "prepared"].includes(task.checkpoint) || task.confirmation ||
      task.blocker && (!task.blocker.resolvedAt || !task.blocker.resolutionEvidence) ||
      task.captchaHandoffs?.some(h => h.state !== "resolved") || task.accessHandoffs?.some(h => h.state !== "resolved"))
    throw new Error("Preserve existing recovery before reconciling a CV.");
  const rows = routingRows(root) ?? [];
  const enabled = rows.filter(r => /^yes$/i.test(r[2]));
  const role = enabled.length === 1 ? enabled[0][0] : chooseRole(root, task, rows);
  const cvs = approvedCvs(root, role) ?? [];
  const cv = cvs.find(c => c.sha256 === task.cvSha256) ?? (cvs.length === 1 ? cvs[0] : undefined);
  if (!cv) throw new Error("Resolve the designated version from the role index and portal requirements.");
  const path = assertRoleCv(root, role, cv.sha256)!;
  const changed = task.selectedRoleId !== role || task.cvSha256 !== cv.sha256 || task.cvVersion !== path;
  const replaceAttachment = attachmentHash !== cv.sha256;
  const next: ApplicationTask = changed || replaceAttachment
    ? { ...task, selectedRoleId: role, cvVersion: path, cvSha256: cv.sha256, checkpoint: "working" }
    : task;
  return { task: next, changed, replaceAttachment };
}

export function assertReviewedCv(root: string, task: ApplicationTask) {
  const path = assertRoleCv(root, task.selectedRoleId!, task.cvSha256!);
  if (!path) return;
  const rows = routingRows(root)!;
  if (rows.filter(r => /^yes$/i.test(r[2])).length > 1 && chooseRole(root, task, rows) !== task.selectedRoleId)
    throw new Error("Reconcile the selected role with the vacancy duties.");
  if (task.cvVersion !== path) throw new Error("Reconcile the task with the exact approved CV path.");
}
