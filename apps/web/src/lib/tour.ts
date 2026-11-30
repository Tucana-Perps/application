import type { TourStep } from "./tour-steps";

export const TOUR_STORAGE_KEY = "priceland.tour.v1";

export type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** The browser storage, or null when it is unavailable or throws (private mode, blocked site data). */
export function safeStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** First visit means no completion record. Without storage, don't auto-start (it would show on every load). */
export function shouldAutoStart(storage: StorageLike | null): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(TOUR_STORAGE_KEY) === null;
  } catch {
    return false;
  }
}

export function markTourDone(storage: StorageLike | null): void {
  try {
    storage?.setItem(TOUR_STORAGE_KEY, "done");
  } catch {
    // Storage full or blocked: the tour may show again next visit, which is harmless.
  }
}

export type ResolvedStep = { step: TourStep; element: Element | null };

/**
 * Pairs each step with its live element. A step whose target is missing is shown centered
 * (element null) or dropped, according to its `ifMissing`.
 */
export function resolveSteps(steps: TourStep[], find: (target: string) => Element | null): ResolvedStep[] {
  const out: ResolvedStep[] = [];
  for (const step of steps) {
    const element = step.target ? find(step.target) : null;
    if (step.target && !element && step.ifMissing === "skip") continue;
    out.push({ step, element });
  }
  return out;
}

/** First visible element with this data-tour value (some appear twice, for desktop and mobile). */
export function findTourTarget(target: string, root: ParentNode = document): Element | null {
  for (const el of root.querySelectorAll(`[data-tour="${target}"]`)) {
    if (el.getClientRects().length > 0) return el;
  }
  return null;
}
