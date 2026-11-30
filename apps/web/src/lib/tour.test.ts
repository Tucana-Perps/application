import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TOUR_STORAGE_KEY, markTourDone, resolveSteps, shouldAutoStart, type StorageLike } from "./tour";
import { TOUR_STEPS } from "./tour-steps";

const componentsDir = fileURLToPath(new URL("../components", import.meta.url));
const source = readdirSync(componentsDir)
  .filter((f) => f.endsWith(".tsx"))
  .map((f) => readFileSync(`${componentsDir}/${f}`, "utf8"))
  .join("\n");

function memoryStorage(init: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...init };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
}
const throwing: StorageLike = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

describe("tour steps", () => {
  it("has 9-11 steps with unique ids and short copy", () => {
    expect(TOUR_STEPS.length).toBeGreaterThanOrEqual(9);
    expect(TOUR_STEPS.length).toBeLessThanOrEqual(11);
    expect(new Set(TOUR_STEPS.map((s) => s.id)).size).toBe(TOUR_STEPS.length);
    for (const s of TOUR_STEPS) expect(s.body.length).toBeLessThan(260);
  });

  it.each(TOUR_STEPS.filter((s) => s.target).map((s) => [s.id, s.target!]))(
    "step %s targets a data-tour attribute that exists in the components (%s)",
    (_id, target) => {
      const literal = source.includes(`data-tour="${target}"`);
      const conditional = new RegExp(`data-tour=\\{[^}]*"${target}"`).test(source); // data-tour={cond ? "x" : undefined}
      const viaData = source.includes(`tour: "${target}"`); // nav items carry their tour id
      expect(literal || conditional || viaData).toBe(true);
    },
  );

  it("drops 'skip' steps and centers 'center' steps when their element is absent", () => {
    const none = resolveSteps(TOUR_STEPS, () => null);
    for (const s of TOUR_STEPS) {
      const r = none.find((x) => x.step.id === s.id);
      if (s.target && s.ifMissing === "skip") expect(r).toBeUndefined();
      else expect(r?.element ?? null).toBeNull();
    }
    expect(none[0]!.step.id).toBe("welcome");
    expect(none.length).toBeGreaterThanOrEqual(6);

    const fake = {} as Element;
    const all = resolveSteps(TOUR_STEPS, () => fake);
    expect(all).toHaveLength(TOUR_STEPS.length);
    expect(all.filter((r) => r.element === fake)).toHaveLength(TOUR_STEPS.filter((s) => s.target).length);
  });
});

describe("first-visit and replay logic", () => {
  it("auto-starts on first visit only", () => {
    const st = memoryStorage();
    expect(shouldAutoStart(st)).toBe(true);
    markTourDone(st);
    expect(st.data[TOUR_STORAGE_KEY]).toBe("done");
    expect(shouldAutoStart(st)).toBe(false);
  });

  it("does not auto-start and does not throw when storage is missing or blocked", () => {
    expect(shouldAutoStart(null)).toBe(false);
    expect(shouldAutoStart(throwing)).toBe(false);
    expect(() => markTourDone(null)).not.toThrow();
    expect(() => markTourDone(throwing)).not.toThrow();
  });

  it("replay ignores the completion record (the header button is always available)", () => {
    expect(source).toMatch(/data-tour="tour-button"/);
    const st = memoryStorage({ [TOUR_STORAGE_KEY]: "done" });
    expect(shouldAutoStart(st)).toBe(false);
    // Replay builds steps the same way regardless of storage.
    expect(resolveSteps(TOUR_STEPS, () => null).length).toBeGreaterThan(0);
  });
});
