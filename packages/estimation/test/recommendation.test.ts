import { test } from "node:test";
import assert from "node:assert/strict";
import { recommendBox, type DetectedItem, type StorageBox, type VisionAnalysis } from "../src/index.js";

const boxes: StorageBox[] = [
  { id: "g", label: "G", usableLengthM: 3, usableWidthM: 3, usableHeightM: 2.8, doorWidthM: 1.5, doorHeightM: 2.4, available: true },
  { id: "p", label: "P", usableLengthM: 1.5, usableWidthM: 2, usableHeightM: 2.5, doorWidthM: 0.9, doorHeightM: 2, available: true },
  { id: "m", label: "M", usableLengthM: 2, usableWidthM: 3, usableHeightM: 2.5, doorWidthM: 1.2, doorHeightM: 2, available: true },
];
const item = (overrides: Partial<DetectedItem>): DetectedItem => ({
  category: "box", quantity: 1, dimensionsM: { length: 0.6, width: 0.4, height: 0.4 }, confidence: 0.9, stackable: true, evidence: "", ...overrides,
});
const analysis = (items: DetectedItem[], confidence: VisionAnalysis["confidence"] = "high"): VisionAnalysis =>
  ({ provider: "test", model: "test", promptVersion: "1", items, confidence, warnings: [] });

test("picks the smallest available box whose floor area fits", () => {
  const result = recommendBox("e1", analysis([item({ quantity: 8 })]), boxes);
  assert.equal(result.status, "recommended");
  assert.equal(result.recommendation?.box.id, "p");
  assert.ok(Math.abs(result.totalVolumeM3 - 0.768) < 1e-9);
  // Stackable boxes are piled up to the box height (2.5 m in P): 0.768 m³ / 2.5 m.
  assert.ok(Math.abs(result.estimatedFloorAreaM2 - 0.768 / 2.5 / 0.68) < 1e-9);
});

test("skips boxes whose door is too small for an item", () => {
  // 1.3 × 1.3 m across: the floor of P would hold it, but only the 1.5 m door of G lets it in.
  const result = recommendBox("e2", analysis([item({ stackable: false, dimensionsM: { length: 1.3, width: 1.3, height: 2.1 } })]), boxes);
  assert.equal(result.recommendation?.box.id, "g");
});

test("an item goes through the door by its two smallest sides", async () => {
  const { passesDoor } = await import("../src/index.js");
  const p = boxes[1]!;
  // A wardrobe 2.1 m tall goes in lying down through a 0.9 × 2.0 m door: its other sides are 0.8 and 0.5 m.
  assert.equal(passesDoor(item({ dimensionsM: { length: 0.8, width: 0.5, height: 2.1 } }), p), true);
  // A 1.0 × 1.0 m cabinet does not go through, whichever way it is carried.
  assert.equal(passesDoor(item({ dimensionsM: { length: 1.0, width: 1.0, height: 1.0 } }), p), false);
  // A sofa 1.0 m deep goes tilted through a 0.9 m door when it may stand up; a rigid item does not.
  const sofa = { dimensionsM: { length: 1.9, width: 1.0, height: 1.0 } };
  assert.equal(passesDoor(item({ ...sofa, upright: true }), p), true);
  assert.equal(passesDoor(item({ ...sofa, upright: false }), p), false);
});

const retractableSofa = (upright: boolean) => item({
  category: "Sofá retrátil de 2 lugares", stackable: false, upright, dimensionsM: { length: 1.9, width: 1.0, height: 1.0 },
});

test("a sofa stored standing up takes the smallest box", () => {
  const standing = recommendBox("e5", analysis([retractableSofa(true)]), boxes);
  assert.equal(standing.recommendation?.box.id, "p");
  assert.ok(Math.abs(standing.estimatedFloorAreaM2 - 1.0 / 0.68) < 1e-9); // on its arm: 1.0 × 1.0 m of floor
  const lying = recommendBox("e6", analysis([retractableSofa(false)]), boxes);
  assert.equal(lying.recommendation?.box.id, "m");
  assert.ok(Math.abs(lying.estimatedFloorAreaM2 - 1.9 / 0.68) < 1e-9);
  // P holds it lying too, once it is inside, so no advice on how to store it.
  assert.ok(!standing.warnings.some((w) => w.includes("em pé")));
});

test("says to store standing up when that is what makes it fit", () => {
  const small: StorageBox = { id: "pp", label: "Box PP", usableLengthM: 1.5, usableWidthM: 1.2, usableHeightM: 2.5, doorWidthM: 1, doorHeightM: 2, available: true };
  const result = recommendBox("e7", analysis([retractableSofa(true)]), [small, ...boxes]);
  assert.equal(result.recommendation?.box.id, "pp");
  assert.ok(result.warnings.includes("Para caber no Box PP, guarde em pé (apoiado na lateral): sofá retrátil de 2 lugares."));
});

test("names only the items that need to stand up to fit the floor", () => {
  const items = [
    item({ category: "Sofá de 3 lugares", stackable: false, upright: true, dimensionsM: { length: 2.1, width: 0.9, height: 0.9 } }),
    retractableSofa(true),
    item({ category: "Bicicleta", stackable: false, upright: true, dimensionsM: { length: 1.8, width: 0.6, height: 1.1 } }),
  ];
  // 4.79 m³ / 2.5 m = 1.92 m² of floor, / 0.68 = 2.82 m². In P (1.5 × 2 m) only the 3-seat sofa (2.1 m) must stand.
  const result = recommendBox("e11", analysis(items), boxes.filter((box) => box.id === "p"));
  assert.equal(result.recommendation?.box.id, "p");
  assert.ok(Math.abs(result.estimatedFloorAreaM2 - (1.701 + 1.9 + 1.188) / 2.5 / 0.68) < 1e-9);
  assert.ok(result.warnings.includes("Para caber no P, guarde em pé (apoiado na lateral): sofá de 3 lugares."), result.warnings.join(" / "));
  // On a 1.8 × 1.8 m floor both sofas must stand; in M (3 m long) nothing needs to.
  const square: StorageBox = { ...boxes[2]!, id: "q", label: "Q", usableLengthM: 1.8, usableWidthM: 1.8 };
  assert.ok(recommendBox("e12", analysis(items), [square]).warnings.includes("Para caber no Q, guarde em pé (apoiado na lateral): sofá de 3 lugares, sofá retrátil de 2 lugares."));
  assert.ok(!recommendBox("e13", analysis(items), boxes.filter((box) => box.id === "m")).warnings.some((w) => w.includes("em pé")));
});

test("the floor comes from the total volume, whatever the storage mode", () => {
  // A 3-seat sofa standing, 8 medium boxes and 4 chairs: 3.37 m³ / 2.5 m = 1.35 m², / 0.68 = 1.98 m² → P (3 m²).
  const items = [
    item({ category: "Sofá de 3 lugares", stackable: false, upright: true, dimensionsM: { length: 2.1, width: 0.9, height: 0.9 } }),
    item({ category: "Caixa média", quantity: 8, stackable: false, dimensionsM: { length: 0.6, width: 0.4, height: 0.4 } }),
    item({ category: "Cadeira", quantity: 4, stackable: true, dimensionsM: { length: 0.5, width: 0.5, height: 0.9 } }),
  ];
  const result = recommendBox("e14", analysis(items), boxes);
  assert.equal(result.recommendation?.box.id, "p");
  assert.ok(Math.abs(result.estimatedFloorAreaM2 - result.totalVolumeM3 / 2.5 / 0.68) < 1e-9);
});

test("an item must fit the floor sides, not only the area", () => {
  // 2.6 m long: P has 3 m² but only 2 m of length; M is 3 m long.
  const long = item({ stackable: false, dimensionsM: { length: 2.6, width: 0.4, height: 0.4 } });
  assert.equal(recommendBox("e8", analysis([long]), boxes).recommendation?.box.id, "m");
  // Too long for any floor and too tall to stand in any box.
  const tooLong = item({ stackable: false, upright: true, dimensionsM: { length: 3.2, width: 0.5, height: 0.5 } });
  assert.equal(recommendBox("e9", analysis([tooLong]), boxes).status, "no_fit");
});

test("items are piled up to the box height", () => {
  // 30 boxes of 0.5 m: 7.5 m² side by side, but 3.75 m³ / 2.5 m = 1.5 m² piled up.
  const result = recommendBox("e10", analysis([item({ quantity: 30, dimensionsM: { length: 0.5, width: 0.5, height: 0.5 } })]), boxes);
  assert.equal(result.recommendation?.box.id, "p");
  assert.ok(Math.abs(result.estimatedFloorAreaM2 - 1.5 / 0.68) < 1e-9);
});

test("low confidence keeps the result in review; nothing fitting returns no_fit", () => {
  assert.equal(recommendBox("e3", analysis([item({ confidence: 0.4 })], "low"), boxes).status, "needs_review");
  const tooBig = recommendBox("e4", analysis([item({ quantity: 200, dimensionsM: { length: 1, width: 1, height: 1 } })]), boxes);
  assert.equal(tooBig.status, "no_fit");
  assert.equal(tooBig.recommendation, undefined);
});

test("area and volume of items and boxes", async () => {
  const { boxFloorAreaM2, boxVolumeM3, estimateSpace, itemVolumeM3 } = await import("../src/index.js");
  const box = { id: "m", label: "Box M", usableLengthM: 2, usableWidthM: 3, usableHeightM: 2.5, doorWidthM: 1.2, doorHeightM: 2, available: true };
  assert.equal(boxFloorAreaM2(box), 6);
  assert.equal(boxVolumeM3(box), 15);
  const item = { category: "box", quantity: 4, dimensionsM: { length: 0.5, width: 0.5, height: 0.4 }, confidence: 0.9, stackable: true, evidence: "" };
  assert.ok(Math.abs(itemVolumeM3(item) - 0.4) < 1e-9);
  const space = estimateSpace([item]);
  assert.ok(Math.abs(space.totalVolumeM3 - 0.4) < 1e-9);
  // Piled up: 0.4 m³ / 2.5 m = 0.16 m², but never less than the floor of one box (0.25 m²).
  assert.ok(Math.abs(space.estimatedFloorAreaM2 - 0.25 / 0.68) < 1e-9);
});
