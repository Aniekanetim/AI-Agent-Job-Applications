import type { BrowserExecution } from "../browser/fallback.js";
import type { CaptchaHandoff } from "../browser/captcha.js";
import type { AccessHandoff } from "../sites/access-handoff.js";
import { assertSiteAction, type SiteExecution, type SitePage } from "../sites/execution.js";
import { inventoryPostings, postingUrl, type AlertInventory } from "../email/inventory-shape.js";
import type { FileEvidence } from "../email/evidence.js";
import { ticketFolder, validateDecision, type TaskDecision } from "./board.js";
import type { BoardFolder, IntakeFolder } from "./board.js";
import { recordTaskCheckpoint } from "./task-control.js";
import type { HumanAttention } from "../attention/types.js";
export type { BoardFolder, IntakeFolder } from "./board.js";
/** Local integrity checks; these do not establish that external evidence is true. */

export interface Blocker {
  attention?: HumanAttention;
  kind?: "captcha" | "siteAccess";
  reason: string;
  lastCompletedStep: string;
  contextPath: string;
  nextAction: string;
  resumeCheckpoint: string;
  resolvedAt?: string;
  resolutionEvidence?: string;
  dependencyIds?: string[];
}

export interface ApplicationTask {
  taskId: string;
  originalIntake: IntakeFolder;
  roleReview?: import("./role-review.js").RoleReview;
  selectedRoleId?: string;
  cvVersion?: string;
  cvSha256?: string;
  checkpoint: "working" | "prepared" | "submissionAttempted" | "confirmed";
  confirmation?: { reference: string; observedAt: string };
  blocker?: Blocker;
  browserExecution?: BrowserExecution;
  captchaHandoffs?: CaptchaHandoff[];
  siteExecution?: SiteExecution;
  siteHistory?: SiteExecution[];
  accessHandoffs?: AccessHandoff[];
  decisions?: TaskDecision[];
  ticket?: FileEvidence;
  /** An actual same-vacancy observation, never an inferred failure after a timeout. */
  submissionResolution?: { state: "notSubmitted"; evidence: FileEvidence };
}

export interface VacancyProgress {
  vacancyKey: string;
  disposition: "pending" | "blocked" | "applied" | "notApplicable" | "cancelled" | "deferred";
  taskId?: string | null;
  taskPath?: string | null;
  confirmationReference?: string | null;
  applicationRecordSaved?: boolean;
  nonapplicationReason?: string | null;
  instructionReference?: string | null;
  postingUrl?: string;
  taskEvidence?: FileEvidence;
  outcomeEvidence?: FileEvidence;
  decision?: TaskDecision;
  taskTransition?: string;
  cancellationCleanupAuthority?: FileEvidence;
}

export interface MessageProgress {
  inboxId: string;
  messageId: string;
  enumerationComplete: boolean;
  cleanupState: "notReady" | "cleanupPending" | "deleted";
  vacancies: VacancyProgress[];
  inventory?: AlertInventory;
}

const supplied = (value: string | null | undefined): boolean =>
  typeof value === "string" && value.trim().length > 0;

const validTime = (value: string | undefined): boolean =>
  supplied(value) && Number.isFinite(Date.parse(value!));

export function canMarkApplied(task: ApplicationTask): boolean {
  return supplied(task.taskId) && task.checkpoint === "confirmed" &&
    !task.accessHandoffs?.some(handoff => handoff.state !== "resolved") &&
    !task.captchaHandoffs?.some(handoff => handoff.state !== "resolved") &&
    (!task.blocker || validTime(task.blocker.resolvedAt) && supplied(task.blocker.resolutionEvidence)) &&
    !task.browserExecution?.handoffs.some(handoff => handoff.state === "awaitingResume") &&
    supplied(task.selectedRoleId) && supplied(task.cvVersion) &&
    /^[a-f0-9]{64}$/i.test(task.cvSha256 ?? "") &&
    supplied(task.confirmation?.reference) && validTime(task.confirmation?.observedAt);
}

export function assertTaskMove(
  task: ApplicationTask, from: BoardFolder, to: BoardFolder, decision?: TaskDecision,
): void {
  if (from === "Content Creation" || to === "Content Creation") throw new Error("Content tickets use the content workflow.");
  if (from === "Applied") throw new Error("An Applied task is not active intake.");
  if (!["Blocked", "To Do", "Cancelled", "Deferred"].includes(from) && from !== task.originalIntake) throw new Error("Preserve the original source; resumed work is queued in To Do.");
  if (to === "Cancelled" || to === "Deferred" || from === "Cancelled" || from === "Deferred") {
    if (!decision) throw new Error("An inactive-task transition requires an explicit saved decision.");
    validateDecision(decision);
    if (decision.from !== from || decision.to !== to || from === to ||
      task.checkpoint === "confirmed" || task.confirmation ||
      task.checkpoint === "submissionAttempted" && task.submissionResolution?.state !== "notSubmitted") {
      throw new Error("Preserve confirmed or uncertain submissions; reconcile their outcome before changing this task.");
    }
    if (from === "Cancelled" && decision.action !== "restore" || from === "Deferred" && to === "To Do" && decision.action !== "resume") {
      throw new Error("Explicitly restore or resume the existing task in To Do.");
    }
    return;
  }
  if (from !== "Blocked" && from !== "To Do" && from !== task.originalIntake) {
    throw new Error("Preserve the original source; resumed work is queued in To Do.");
  }
  if (to === "Blocked") {
    if (from === "Blocked") throw new Error("An unchanged blocker needs no move.");
    const b = task.blocker;
    if (!b || ![b.reason, b.lastCompletedStep, b.contextPath, b.nextAction,
      b.resumeCheckpoint].every(supplied)) {
      throw new Error("Blocked requires a specific dependency and resumption details.");
    }
    return;
  }
  if (from === "Blocked") {
    // The user's move queues inspection of this task. It does not clear its
    // blocker, CAPTCHA, access handoff or uncertain submission checkpoint.
    if (to !== "To Do") throw new Error("The user requeues a Blocked task in To Do.");
    if (decision?.action === "unblock") {
      validateDecision(decision);
      if (decision.from !== from || decision.to !== to || !validTime(task.blocker?.resolvedAt) || !supplied(task.blocker?.resolutionEvidence) ||
        task.captchaHandoffs?.some(handoff => handoff.state !== "resolved") || task.accessHandoffs?.some(handoff => handoff.state !== "resolved") ||
        task.browserExecution?.handoffs.some(handoff => handoff.state === "awaitingResume") || ["submissionAttempted", "confirmed"].includes(task.checkpoint)) {
        throw new Error("Verify every dependency and resolve any submission or browser handoff before automatic requeue.");
      }
    }
    return;
  }
  if (to !== "Applied" || !canMarkApplied(task)) {
    throw new Error("Applied requires a confirmed outcome and selected role/CV identity.");
  }
}

/** Persist this result before the one final browser action; an attempted action is not success. */
export function markSubmissionAttempted(task: ApplicationTask, root?: string, currentPage?: SitePage): ApplicationTask {
  if (!supplied(task.taskId) || task.checkpoint !== "prepared" || !supplied(task.selectedRoleId) || !supplied(task.cvVersion) ||
    !/^[a-f0-9]{64}$/i.test(task.cvSha256 ?? "") ||
    task.captchaHandoffs?.some(handoff => handoff.state !== "resolved") ||
    task.accessHandoffs?.some(handoff => handoff.state !== "resolved") ||
    task.browserExecution?.handoffs.some(handoff => handoff.state === "awaitingResume") ||
    task.blocker && (!validTime(task.blocker.resolvedAt) || !supplied(task.blocker.resolutionEvidence))) {
    throw new Error("Review and prepare this application with all dependencies resolved before submitting once.");
  }
  if (!root || !currentPage) throw new Error("Inspect the current page and validate its registered site context before a new submission attempt. Historical confirmed records remain intact.");
  assertSiteAction(root, task, currentPage, "submit");
  const next: ApplicationTask = { ...structuredClone(task), checkpoint: "submissionAttempted" };
  recordTaskCheckpoint(root, next);
  return next;
}

function isAppliedRecord(path: string | null | undefined): boolean {
  if (!supplied(path)) return false;
  const parts = path!.replaceAll("\\", "/").split("/");
  return parts.length === 3 && parts[0] === "Task Board" && parts[1] === "Applied" &&
    parts[2] !== ".md" && parts[2].endsWith(".md") &&
    !parts[2].includes(":") && !parts.some(p => p === ".." || p === "." || p === "");
}

export function messageReadyForDeletion(message: MessageProgress): boolean {
  if (!supplied(message.inboxId) || !supplied(message.messageId) ||
    !message.enumerationComplete || message.vacancies.length === 0) return false;
  const keys = message.vacancies.map(v => v.vacancyKey);
  if (keys.some(key => !supplied(key)) || new Set(keys).size !== keys.length) return false;
  const postings = inventoryPostings(message.inventory);
  if (!postings || postings.size !== keys.length || keys.some(key => !postings.has(key))) return false;
  const taskIds = new Set<string>(), taskPaths = new Set<string>(), outcomes = new Set<string>();
  return message.vacancies.every(v => {
    if (v.taskTransition) return false;
    try { if (!v.postingUrl || postingUrl(v.postingUrl) !== postings.get(v.vacancyKey) || !v.outcomeEvidence) return false; } catch { return false; }
    if (outcomes.has(v.outcomeEvidence.path)) return false; outcomes.add(v.outcomeEvidence.path);
    if (v.disposition === "applied") {
      if (!v.taskId || !v.taskPath || !v.taskEvidence || v.taskEvidence.path !== v.taskPath || taskIds.has(v.taskId) || taskPaths.has(v.taskPath)) return false;
      taskIds.add(v.taskId); taskPaths.add(v.taskPath);
      return supplied(v.taskId) && isAppliedRecord(v.taskPath) &&
        v.applicationRecordSaved === true && supplied(v.confirmationReference);
    }
    if (v.disposition === "notApplicable") {
      return supplied(v.nonapplicationReason) && supplied(v.instructionReference);
    }
    if (v.disposition === "cancelled") {
      try { if (ticketFolder(v.taskPath ?? "") !== "Cancelled") return false; } catch { return false; }
      if (v.taskId && taskIds.has(v.taskId) || v.taskPath && taskPaths.has(v.taskPath)) return false;
      if (v.taskId) taskIds.add(v.taskId); if (v.taskPath) taskPaths.add(v.taskPath);
      return !!v.taskId && !!v.taskPath && v.taskPath.startsWith("Task Board/Cancelled/") &&
        !!v.taskEvidence && !!v.decision && v.decision.action === "cancel" && !!v.cancellationCleanupAuthority;
    }
    return false;
  });
}

export class DiscoveryRequired extends Error {
  constructor(site: string) {
    super(`${site}: no observed website routine exists; follow discovery-workflow.md.`);
    this.name = "DiscoveryRequired";
  }
}

/** Inputs are supplied from one private role profile, never embedded in adapters. */
export interface ApplicationInputs {
  taskId: string;
  roleProfileId: string;
  jobUrl: string;
  cvPath: string;
  cvVersion: string;
  cvSha256: string;
  answers: Readonly<Record<string, string>>;
  saveCheckpoint: (checkpoint: "prepared" | "submissionAttempted") => Promise<void>;
}

export interface ConfirmedApplication {
  taskId: string;
  confirmationReference: string;
  confirmedAt: string;
  evidenceReference: string;
}
