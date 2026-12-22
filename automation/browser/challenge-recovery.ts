import { randomUUID } from "node:crypto";
import { evidenceFile, readEvidence, type FileEvidence } from "../email/evidence.js";
import { savePrivateJson } from "../workflow/private-json.js";
import { loadTaskControl, transitionTask } from "../workflow/task-control.js";
import { challengeWatches, verifyObservation, type ChallengeWatch, type ClearanceObservation } from "./challenge-watch.js";

export function resumeObservedChallenge(root: string, evidence: FileEvidence) {
  if (!/^\.local\/[\w/-]+\.json$/.test(evidence.path) || evidence.path.includes("..")) throw new Error("Use private observation evidence.");
  const o: ClearanceObservation = JSON.parse(readEvidence(root, evidence).toString());
  const w = challengeWatches(root).find(row => row.taskId === o.taskId && row.handoffId === o.handoffId);
  if (!w || o.clearance === "pending" || o.clearance === "unknown") return { kind: "waiting" as const };
  verifyObservation(w, o);
  const data = loadTaskControl(root, w.taskId).data;
  if (!data || !data.path.startsWith("Task Board/Blocked/") || data.ticket.sha256 !== w.ticketSha256 ||
      data.request || data.action || data.transition || data.task.blocker?.dependencyIds?.length)
    throw new Error("Preserve active ownership and any additional dependencies.");
  const path = ".local/challenge-reports/" + randomUUID() + ".json";
  savePrivateJson(root, path, { taskId: w.taskId, ticketSha256: w.ticketSha256, resolvedAt: o.observedAt,
    dependencies: [{ id: "blocker", evidence }] }, null);
  return transitionTask({ root, task: data.task, path: data.path, action: "unblock", actor: "agent",
    observedAt: o.observedAt, reason: "Verified clearance and the same unsubmitted application in the existing session.",
    challengeObservation: evidence, authority: evidenceFile(root, path) });
}

/** Run between independent jobs. Observers only inspect an existing session, never navigate or submit. */
export async function checkChallenges(root: string,
  inspect: (watch: ChallengeWatch, signal: AbortSignal) => Promise<ClearanceObservation | undefined>,
  timeoutMs = 5000, stop?: AbortSignal) {
  const watches = challengeWatches(root);
  return Promise.all(watches.map(async w => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = stop ? AbortSignal.any([deadline, stop]) : deadline;
    if (signal.aborted) return { taskId: w.taskId, kind: "waiting" };
    try {
      const o = await Promise.race([inspect({ ...w }, signal), new Promise<undefined>(resolve =>
        signal.addEventListener("abort", () => resolve(undefined), { once: true }))]);
      if (!o || signal.aborted || o.clearance === "pending" || o.clearance === "unknown")
        return { taskId: w.taskId, kind: "waiting" };
      verifyObservation(w, o);
      const path = ".local/challenge-observations/" + randomUUID() + ".json";
      savePrivateJson(root, path, o, null);
      const result = resumeObservedChallenge(root, evidenceFile(root, path));
      return { taskId: w.taskId, kind: result.kind };
    } catch { return { taskId: w.taskId, kind: "needsInspection" }; }
  }));
}

/** Run alongside normal intake while a browser-owning host is active. No new scheduler. */
export function startChallengeRecovery(root: string, inspect: Parameters<typeof checkChallenges>[1],
  onReady: (taskId: string) => void, onIssue: (taskId?: string) => void, intervalMs = 5000) {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  async function tick() {
    try {
      const results = await checkChallenges(root, inspect, 5000, controller.signal);
      for (const result of results) {
        if (controller.signal.aborted) return;
        if (result.kind === "moved") onReady(result.taskId);
        if (result.kind === "needsInspection") onIssue(result.taskId);
      }
    } catch { onIssue(); }
    finally {
      if (!controller.signal.aborted) timer = setTimeout(tick, intervalMs).unref();
    }
  }
  void tick();
  return () => { controller.abort(); clearTimeout(timer); };
}
