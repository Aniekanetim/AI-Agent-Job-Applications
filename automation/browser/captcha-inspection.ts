import type { ChallengeWatch, ClearanceObservation } from "./challenge-watch.js";
import type { Page } from "playwright";

export type CaptchaInspection = { state: "humanRequired" | "cleared" | "notObserved" | "unknown"; provider: "hcaptcha" | null };

/** Read only the observed hCaptcha checkbox. Never click it, solve a puzzle or read/inject a response token. */
export async function inspectHcaptcha(page: Page): Promise<CaptchaInspection> {
  try {
    const widgets = page.locator('iframe[title="Widget containing checkbox for hCaptcha security challenge"]');
    if (!await widgets.count()) return { state: "notObserved", provider: null };
    let inspected = 0;
    for (const widget of await widgets.all()) {
      if (!await widget.isVisible()) continue;
      const frame = await (await widget.elementHandle())?.contentFrame();
      if (!frame) return { state: "unknown", provider: "hcaptcha" };
      const checkbox = frame.getByRole("checkbox");
      await checkbox.first().waitFor({ state: "visible", timeout: 3_000 });
      if (await checkbox.count() !== 1 || !await checkbox.isVisible()) return { state: "unknown", provider: "hcaptcha" };
      inspected++;
      if (!await checkbox.isChecked()) return { state: "humanRequired", provider: "hcaptcha" };
    }
    return { state: inspected ? "cleared" : "unknown", provider: "hcaptcha" };
  } catch { return { state: "unknown", provider: "hcaptcha" }; }
}

/** A known challenge must be rechecked immediately before submission; absence is not clearance. */
export function assertCaptchaInspection(inspection: CaptchaInspection, expected: boolean): void {
  if (inspection.state !== "cleared" && !(inspection.state === "notObserved" && !expected)) {
    throw new Error("CAPTCHA needs human completion or a current clearance check; preserve the checkpoint and do not submit.");
  }
}

/** Inspect the original Page only. The site adapter verifies the actual vacancy and form. */
export async function observeCheckedWidget(page: Page, watch: ChallengeWatch,
  signal: AbortSignal, verifyDraft: (page: Page, signal: AbortSignal) => Promise<{
    url: string; sessionReference: string; sessionVerified: boolean; sameVacancyVerified: boolean;
    outcome: "notSubmitted" | "unknown" | "confirmed"; draftReference: string | null;
    fieldsReviewed: boolean; cvChecked: boolean;
  }>): Promise<ClearanceObservation | undefined> {
  if (watch.browser !== "playwright" || signal.aborted || page.isClosed()) return;
  const original = page.url();
  if ((await inspectHcaptcha(page)).state !== "cleared" || signal.aborted) return;
  const draft = await verifyDraft(page, signal);
  if (signal.aborted || page.isClosed() || original !== page.url() || !draft.sessionVerified ||
      !draft.sameVacancyVerified || draft.sessionReference !== watch.sessionReference ||
      draft.outcome !== "notSubmitted" || !draft.fieldsReviewed || !draft.cvChecked ||
      (await inspectHcaptcha(page)).state !== "cleared" || page.url() !== original || signal.aborted) return;
  return { ...watch, ...draft, observedAt: new Date().toISOString(), clearance: "checkedWidget",
    observedState: "Visible hCaptcha checkbox checked before and after same-draft verification" };
}
