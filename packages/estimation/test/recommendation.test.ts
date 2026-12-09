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
  assert.ok(Math.abs(result.estimatedFloorAreaM2 - 1.92 / 0.68) < 1e-9);
});

test("skips boxes whose door is too small for an item", () => {
  const result = recommendBox("e2", analysis([item({ dimensionsM: { length: 2.1, width: 1.3, height: 0.9 } })]), boxes);
  assert.equal(result.recommendation?.box.id, "g");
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
  assert.ok(Math.abs(space.estimatedFloorAreaM2 - 1 / 0.68) < 1e-9);
});
