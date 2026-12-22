import type { TaskControl } from "../workflow/task-control.js";
import { readPrivateJson, savePrivateJson } from "../workflow/private-json.js";
import { digest, readEvidence, type FileEvidence } from "../email/evidence.js";
import { pendingCaptcha, resolveCaptcha } from "./captcha.js";
import { resolveSiteAccess } from "../sites/access-handoff.js";

const index = ".local/challenge-watches.json";
export interface ChallengeWatch {
  taskId: string;
  handoffId: string;
  ticketSha256: string;
  vacancyUrlSha256: string;
  browser: string;
  sessionReference: string;
  detectedAt: string;
  kind: "captcha" | "siteAccess";
}

function projection(data: TaskControl): ChallengeWatch | undefined {
  const t = data.task;
  if (!data.path.startsWith("Task Board/Blocked/") || data.request || data.action || data.transition ||
      !["working", "prepared"].includes(t.checkpoint) || t.confirmation || t.blocker?.resolvedAt ||
      t.browserExecution?.handoffs.some(h => h.state === "awaitingResume")) return;
  const kind = t.blocker?.kind;
  if (kind !== "captcha" && kind !== "siteAccess") return;
  const pending = kind === "captcha" ? pendingCaptcha(t) : t.accessHandoffs?.find(h => h.state === "awaitingHuman");
  if (!pending || pending.sessionAccess !== "visible") return;
  return { taskId: t.taskId, handoffId: "id" in pending ? pending.id : pending.handoffId,
    vacancyUrlSha256: digest("id" in pending ? pending.url : pending.jobUrl),
    ticketSha256: data.ticket.sha256, browser: pending.browser, sessionReference: pending.sessionReference,
    detectedAt: pending.detectedAt, kind };
}

export function challengeWatches(root: string) {
  const { data } = readPrivateJson(root, index);
  if (data !== null && (!Array.isArray(data) || data.some(row => !row?.handoffId || !row?.taskId || !row?.sessionReference))) throw new Error("Repair the private challenge watch list.");
  return (data ?? []) as ChallengeWatch[];
}

// The dispatcher only reads this compact projection. No inactive queue traversal.
export function syncChallengeWatch(root: string, data: TaskControl) {
  const next = projection(data);
  for (let attempt = 0; attempt < 4; attempt++) {
    const loaded = readPrivateJson(root, index);
    const rows = (loaded.data ?? []) as ChallengeWatch[];
    if (JSON.stringify(rows.find(r => r.taskId === data.taskId)) === JSON.stringify(next)) return;
    const updated = rows.filter(r => r.taskId !== data.taskId);
    if (next) updated.push(next);
    try { savePrivateJson(root, index, updated, loaded.revision); return; }
    catch (error) { if (attempt === 3) throw error; }
  }
}

export interface ClearanceObservation extends ChallengeWatch {
  observedAt: string;
  url: string;
  sessionVerified: boolean;
  sameVacancyVerified: boolean;
  outcome: "notSubmitted" | "unknown" | "confirmed";
  clearance: "checkedWidget" | "verifiedDestination" | "unknown" | "pending";
  // Site-specific positive post-challenge state, or an observed checked checkbox.
  observedState: string;
  draftReference?: string | null;
  fieldsReviewed?: boolean;
  cvChecked?: boolean;
}

export function verifyObservation(w: ChallengeWatch, o: ClearanceObservation, now = Date.now()) {
  const age = now - Date.parse(o.observedAt);
  if (o.vacancyUrlSha256 !== w.vacancyUrlSha256 || digest(o.url) !== w.vacancyUrlSha256 ||
      !Number.isFinite(Date.parse(w.detectedAt)) || !Number.isFinite(age) || age < 0 || age > 120_000 || Date.parse(o.observedAt) <= Date.parse(w.detectedAt) ||
      o.taskId !== w.taskId || o.handoffId !== w.handoffId || o.kind !== w.kind || o.detectedAt !== w.detectedAt ||
      o.browser !== w.browser || o.sessionReference !== w.sessionReference || o.ticketSha256 !== w.ticketSha256 ||
      o.sameVacancyVerified !== true || o.sessionVerified !== true || o.outcome !== "notSubmitted" ||
      !["checkedWidget", "verifiedDestination"].includes(o.clearance) || !o.observedState?.trim())
    throw new Error("Keep the handoff parked until fresh positive clearance and an unsubmitted vacancy are verified.");
}

// Called under transitionTask ownership, before the existing unblock journal is committed.
export function resolveObservedChallenge(root: string, data: TaskControl, evidence: FileEvidence) {
  const w = projection(data);
  if (!w || !evidence.path.startsWith(".local/")) throw new Error("Preserve the original challenge checkpoint.");
  const o: ClearanceObservation = JSON.parse(readEvidence(root, evidence).toString());
  verifyObservation(w, o);
  const t = data.task;
  if (w.kind === "siteAccess") {
    return resolveSiteAccess(root, t, { id: w.handoffId, siteId: t.siteExecution!.siteId, taskId: w.taskId,
      browser: t.siteExecution!.browser, sessionReference: w.sessionReference, url: o.url, observedAt: o.observedAt,
      evidence, clearanceObservation: evidence.path, challengeCleared: true, sameVacancyVerified: true,
      sessionVerified: true, outcome: "notSubmitted" });
  }
  const h = pendingCaptcha(t)!;
  if (o.fieldsReviewed !== true || o.cvChecked !== true || o.draftReference !== h.draftReference)
    throw new Error("Verify the existing draft, fields and CV.");
  const next = resolveCaptcha(t, { taskId: w.taskId, handoffId: w.handoffId, jobUrl: o.url,
    browser: h.browser, sessionReference: w.sessionReference, sessionVerified: true, sessionVisible: true,
    sameVacancyVerified: true, observedAt: o.observedAt, evidenceReference: evidence.path,
    submissionEvidenceReference: evidence.path, outcome: "notSubmitted", clearanceObservation: evidence.path,
    challengeCleared: true, fieldsReviewed: true, cvChecked: true, recovery: "sameSession", draftReference: h.draftReference });
  if (next.siteExecution) delete next.siteExecution.access;
  return next;
}
