import type { DetectedItem, EstimateResult, StorageBox, VisionAnalysis } from "./model.js";
export const ALGORITHM_VERSION = "space-fit-0.1.0";
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
/** Share of a box floor that items really use, leaving room for access and imperfect packing; calibrate with real move data. */
export const FLOOR_PACKING_FACTOR = 0.68;

/** Volume of one line of the inventory (all units). */
export const itemVolumeM3 = (i: DetectedItem) => i.dimensionsM.length * i.dimensionsM.width * i.dimensionsM.height * i.quantity;
/** Usable floor area and volume of a box. */
export const boxFloorAreaM2 = (b: StorageBox) => b.usableLengthM * b.usableWidthM;
export const boxVolumeM3 = (b: StorageBox) => b.usableLengthM * b.usableWidthM * b.usableHeightM;

/** Total volume of the items and the floor area they need in a box. */
export function estimateSpace(items: DetectedItem[]): { totalVolumeM3: number; estimatedFloorAreaM2: number } {
  const totalVolumeM3 = items.reduce((sum, item) => sum + itemVolumeM3(item), 0);
  const rawFootprintM2 = items.reduce((sum, item) => sum + item.dimensionsM.length * item.dimensionsM.width * item.quantity, 0);
  return { totalVolumeM3, estimatedFloorAreaM2: rawFootprintM2 / FLOOR_PACKING_FACTOR };
}

export function recommendBox(estimateId: string, analysis: VisionAnalysis, boxes: StorageBox[]): EstimateResult {
  const { totalVolumeM3, estimatedFloorAreaM2 } = estimateSpace(analysis.items);
  const eligible = boxes.filter((b) => b.available && analysis.items.length > 0)
    .filter((b) => boxFloorAreaM2(b) >= estimatedFloorAreaM2)
    .filter((b) => b.usableHeightM >= Math.max(...analysis.items.map((i) => i.dimensionsM.height), 0))
    .filter((b) => analysis.items.every((i) => {
      const itemShortSide = Math.min(i.dimensionsM.length, i.dimensionsM.width);
      const itemLongSide = Math.max(i.dimensionsM.length, i.dimensionsM.width);
      const openingShortSide = Math.min(b.doorWidthM, b.doorHeightM);
      const openingLongSide = Math.max(b.doorWidthM, b.doorHeightM);
      return itemShortSide <= openingShortSide && itemLongSide <= openingLongSide;
    }))
    .sort((a, b) => boxFloorAreaM2(a) - boxFloorAreaM2(b));
  const best = eligible[0];
  const lowConfidence = analysis.confidence === "low" || analysis.items.some((i) => i.confidence < 0.55);
  const warnings = [...analysis.warnings];
  if (!analysis.items.length) warnings.push("Nenhum item foi identificado; peça novas fotos ou encaminhe para atendimento.");
  if (lowConfidence) warnings.push("Confirme itens e dimensões antes de fechar a locação.");
  if (analysis.items.some((i) => !i.stackable)) warnings.push("Há itens marcados como não empilháveis.");
  if (!best) return {
    estimateId, status: "no_fit", algorithmVersion: ALGORITHM_VERSION, totalVolumeM3,
    estimatedFloorAreaM2, confidence: analysis.confidence, items: analysis.items,
    alternatives: boxes.filter((b) => b.available).sort((a, b) => boxFloorAreaM2(a) - boxFloorAreaM2(b)).slice(0, 3),
    warnings: [...warnings, "Nenhum box disponível atende à área estimada; encaminhe para atendimento."],
  };
  const floorArea = boxFloorAreaM2(best);
  return {
    estimateId, status: lowConfidence ? "needs_review" : "recommended",
    algorithmVersion: ALGORITHM_VERSION, totalVolumeM3, estimatedFloorAreaM2,
    confidence: analysis.confidence, items: analysis.items,
    recommendation: {
      box: best, floorUtilization: clamp(estimatedFloorAreaM2 / floorArea, 0, 1),
      remainingVolumeM3: Math.max(0, boxVolumeM3(best) - totalVolumeM3),
    },
    alternatives: eligible.slice(1, 4), warnings,
  };
}