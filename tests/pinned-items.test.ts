import { describe, expect, it } from "vitest";
import {
  comparePinPriority,
  computeTogglePinAction,
  DEFAULT_PIN_SHORTCUT,
  makePinnedItemKey,
  matchesPinShortcut,
  normalizeShortcut,
  parsePinnedItemKeys,
  partitionTopLevelRowsByPin,
  serializePinnedItemKeys,
} from "../src/core/pinned-items";

describe("pinned-items key helpers & persistence", () => {
  it("builds and round-trips library-scoped item keys", () => {
    const k1 = makePinnedItemKey(1, "ABCD1234");
    const k2 = makePinnedItemKey(2, "EFGH5678");
    expect(k1).toBe("1:ABCD1234");
    expect(makePinnedItemKey(1, "")).toBe("");

    const serialized = serializePinnedItemKeys([k1, k2, k1, "invalid", ""]);
    const parsed = parsePinnedItemKeys(serialized);
    expect([...parsed]).toEqual(["1:ABCD1234", "2:EFGH5678"]);
    expect(parsePinnedItemKeys("not-json").size).toBe(0);
  });

  it("toggles single and multi-selected items predictably", () => {
    const initial = new Set(["1:AAA"]);

    // Mixed selection -> pins all selected items
    const pinMixed = computeTogglePinAction(["1:AAA", "1:BBB", "1:BBB"], initial);
    expect(pinMixed.mode).toBe("pin");
    expect(pinMixed.changedKeys).toEqual(["1:BBB"]);
    expect([...pinMixed.nextPinned]).toEqual(["1:AAA", "1:BBB"]);

    // All selected already pinned -> unpins all selected items
    const unpinAll = computeTogglePinAction(["1:AAA", "1:BBB"], pinMixed.nextPinned);
    expect(unpinAll.mode).toBe("unpin");
    expect(unpinAll.changedKeys).toEqual(["1:AAA", "1:BBB"]);
    expect(unpinAll.nextPinned.size).toBe(0);
  });
});

describe("pinned-items sorting invariants", () => {
  const sampleItems = [
    { id: "1:A", title: "Alpha", year: 2018 },
    { id: "1:B", title: "Beta", year: 2024 },
    { id: "1:C", title: "Gamma", year: 2020 },
    { id: "1:D", title: "Delta", year: 2022 },
  ];

  function sortWithPins(
    pinned: Set<string>,
    field: "title" | "year",
    direction: 1 | -1,
  ) {
    return [...sampleItems].sort((a, b) => {
      const pinCmp = comparePinPriority(pinned.has(a.id), pinned.has(b.id));
      if (pinCmp !== 0) return pinCmp;
      const base =
        field === "title" ? a.title.localeCompare(b.title) : a.year - b.year;
      return base * direction;
    });
  }

  it("keeps pinned items strictly at the top regardless of sort field and direction", () => {
    const pinned = new Set(["1:C", "1:A"]);

    // Title ascending: pinned (Alpha, Gamma) first, then unpinned (Beta, Delta)
    expect(sortWithPins(pinned, "title", 1).map((x) => x.title)).toEqual([
      "Alpha",
      "Gamma",
      "Beta",
      "Delta",
    ]);

    // Title descending: pinned (Gamma, Alpha) STILL first, then unpinned (Delta, Beta)
    expect(sortWithPins(pinned, "title", -1).map((x) => x.title)).toEqual([
      "Gamma",
      "Alpha",
      "Delta",
      "Beta",
    ]);

    // Year ascending: pinned (2018, 2020) first, then unpinned (2022, 2024)
    expect(sortWithPins(pinned, "year", 1).map((x) => x.year)).toEqual([
      2018, 2020, 2022, 2024,
    ]);

    // Year descending: pinned (2020, 2018) STILL first, then unpinned (2024, 2022)
    expect(sortWithPins(pinned, "year", -1).map((x) => x.year)).toEqual([
      2020, 2018, 2024, 2022,
    ]);
  });

  it("partitions top-level rows while keeping child rows attached to their parent", () => {
    const rows = [
      { id: "unpinned-1", level: 0, pinned: false },
      { id: "unpinned-1-pdf", level: 1, pinned: false },
      { id: "pinned-1", level: 0, pinned: true },
      { id: "pinned-1-pdf", level: 1, pinned: false },
      { id: "pinned-1-note", level: 1, pinned: false },
      { id: "unpinned-2", level: 0, pinned: false },
      { id: "pinned-2", level: 0, pinned: true },
    ];

    const out = partitionTopLevelRowsByPin(rows, (r) => r.pinned);
    expect(out.map((r) => r.id)).toEqual([
      "pinned-1",
      "pinned-1-pdf",
      "pinned-1-note",
      "pinned-2",
      "unpinned-1",
      "unpinned-1-pdf",
      "unpinned-2",
    ]);
  });
});

describe("pinned-items shortcut matching", () => {
  it("normalizes shortcut strings and falls back cleanly", () => {
    expect(normalizeShortcut("shift+p")).toBe("Shift+P");
    expect(normalizeShortcut("cmd + shift + p")).toBe("Cmd+Shift+P");
    expect(normalizeShortcut("accel+alt+p")).toBe("Mod+Alt+P");
    expect(normalizeShortcut("")).toBe(DEFAULT_PIN_SHORTCUT);
  });

  it("matches Shift+P, Alt+P (macOS Option key code), and Mod shortcuts accurately", () => {
    expect(
      matchesPinShortcut({ key: "P", shiftKey: true, ctrlKey: false, metaKey: false, altKey: false }, "Shift+P"),
    ).toBe(true);
    expect(
      matchesPinShortcut({ key: "P", shiftKey: true, ctrlKey: true, metaKey: false, altKey: false }, "Shift+P"),
    ).toBe(false);
    expect(
      matchesPinShortcut({ key: "P", shiftKey: true, repeat: true }, "Shift+P"),
    ).toBe(false);

    // macOS Option+P produces ev.key === "π" with ev.code === "KeyP"
    expect(
      matchesPinShortcut({ key: "π", code: "KeyP", altKey: true }, "Alt+P", true),
    ).toBe(true);

    // Mod resolves to metaKey on macOS and ctrlKey on Windows/Linux
    expect(
      matchesPinShortcut({ key: "p", metaKey: true, shiftKey: true }, "Mod+Shift+P", true),
    ).toBe(true);
    expect(
      matchesPinShortcut({ key: "p", ctrlKey: true, shiftKey: true }, "Mod+Shift+P", true),
    ).toBe(false);
    expect(
      matchesPinShortcut({ key: "p", ctrlKey: true, shiftKey: true }, "Mod+Shift+P", false),
    ).toBe(true);
  });
});
