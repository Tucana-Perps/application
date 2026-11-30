"use client";

import "driver.js/dist/driver.css";
import "./onboarding-tour.css";
import type { Driver, DriveStep } from "driver.js";
import { CircleHelp } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";
import { findTourTarget, markTourDone, resolveSteps, safeStorage, shouldAutoStart } from "@/lib/tour";
import { TOUR_FINISH_LABEL, TOUR_STEPS } from "@/lib/tour-steps";
import { Button } from "./ui/button";

const READY_TIMEOUT_MS = 6000;

/** Resolves once the land grid has rendered (or after a timeout, so the tour still runs centered). */
function waitForGrid(signal: { cancelled: boolean }): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      if (signal.cancelled) return;
      if (findTourTarget("grid") || Date.now() - started > READY_TIMEOUT_MS) resolve();
      else setTimeout(tick, 150);
    };
    tick();
  });
}

async function startTour(): Promise<Driver> {
  const { driver } = await import("driver.js");
  const resolved = resolveSteps(TOUR_STEPS, (t) => findTourTarget(t));
  const steps: DriveStep[] = resolved.map(({ step }) => ({
    // Look the element up again when the step is shown: the grid may finish loading mid-tour.
    // If it is still missing, driver.js centers the popover.
    element: step.target ? () => findTourTarget(step.target!) ?? (undefined as unknown as Element) : undefined,
    popover: { title: step.title, description: step.body },
  }));

  const d = driver({
    steps,
    animate: true,
    smoothScroll: true,
    allowClose: true, // Esc and overlay click close
    allowKeyboardControl: true, // arrow keys navigate
    showProgress: true,
    progressText: "{{current}} / {{total}}",
    showButtons: ["next", "previous", "close"],
    nextBtnText: "Next",
    prevBtnText: "Back",
    doneBtnText: TOUR_FINISH_LABEL,
    popoverClass: "priceland-tour",
    stagePadding: 4,
    stageRadius: 6,
    overlayOpacity: 0.65,
    onPopoverRender(popover) {
      const skip = document.createElement("button");
      skip.type = "button";
      skip.className = "priceland-tour-skip";
      skip.textContent = "Skip";
      skip.addEventListener("click", () => d.destroy());
      if (!d.isLastStep()) popover.footer.prepend(skip);
      popover.closeButton.setAttribute("aria-label", "Close tour");
      popover.wrapper.setAttribute("role", "dialog");
      popover.wrapper.setAttribute("aria-labelledby", "driver-popover-title");
      // driver.js focuses the first control (the close button) after rendering; move focus to Next
      // so Enter advances instead of closing.
      setTimeout(() => popover.nextButton.focus({ preventScroll: true }), 0);
    },
    onNextClick() {
      if (!d.isLastStep()) return d.moveNext();
      d.destroy();
      const cell = findTourTarget("cell");
      if (cell instanceof HTMLElement) {
        cell.scrollIntoView({ block: "center", inline: "center" });
        cell.click(); // opens the slot drawer; nothing is sent until the user confirms a bid
      }
    },
    onDestroyed() {
      markTourDone(safeStorage());
    },
  });
  d.drive();
  return d;
}

/** Header "Tour" button. Also auto-starts the tour once for first-time visitors on the land page. */
export function TourButton() {
  const pathname = usePathname();
  const router = useRouter();
  const active = useRef<Driver | null>(null);
  const pending = useRef(false);

  const run = useCallback(async (signal: { cancelled: boolean }) => {
    await waitForGrid(signal);
    if (signal.cancelled || active.current?.isActive()) return;
    try {
      active.current = await startTour();
    } catch {
      // The tour is optional; never break the page over it.
    }
  }, []);

  useEffect(() => {
    if (pathname !== "/") return;
    if (!pending.current && !shouldAutoStart(safeStorage())) return;
    pending.current = false;
    const signal = { cancelled: false };
    void run(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [pathname, run]);

  useEffect(() => () => active.current?.destroy(), []);

  const replay = () => {
    active.current?.destroy();
    if (pathname !== "/") {
      pending.current = true;
      router.push("/");
      return;
    }
    void run({ cancelled: false });
  };

  return (
    <Button size="sm" variant="ghost" onClick={replay} aria-label="Start the tour" data-tour="tour-button">
      <CircleHelp /> <span className="hidden lg:inline">Tour</span>
    </Button>
  );
}
