import type { DetectedItem, EstimateResult, StorageBox, VisionAnalysis } from "./model.js";
export const ALGORITHM_VERSION = "space-fit-0.1.0";
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const itemVolume = (i: DetectedItem) => i.dimensionsM.length * i.dimensionsM.width * i.dimensionsM.height * i.quantity;

export function recommendBox(estimateId: string, analysis: VisionAnalysis, boxes: StorageBox[]): EstimateResult {
  const totalVolumeM3 = analysis.items.reduce((sum, item) => sum + itemVolume(item), 0);
  const rawFootprintM2 = analysis.items.reduce((sum, item) =>
    sum + item.dimensionsM.length * item.dimensionsM.width * item.quantity, 0);
  // Headroom for access and imperfect packing; calibrate with real move data.
  const estimatedFloorAreaM2 = rawFootprintM2 / 0.68;
  const eligible = boxes.filter((b) => b.available && analysis.items.length > 0)
    .filter((b) => b.usableLengthM * b.usableWidthM >= estimatedFloorAreaM2)
    .filter((b) => b.usableHeightM >= Math.max(...analysis.items.map((i) => i.dimensionsM.height), 0))
    .filter((b) => analysis.items.every((i) => {
      const itemShortSide = Math.min(i.dimensionsM.length, i.dimensionsM.width);
      const itemLongSide = Math.max(i.dimensionsM.length, i.dimensionsM.width);
      const openingShortSide = Math.min(b.doorWidthM, b.doorHeightM);
      const openingLongSide = Math.max(b.doorWidthM, b.doorHeightM);
      return itemShortSide <= openingShortSide && itemLongSide <= openingLongSide;
    }))
    .sort((a, b) => a.usableLengthM * a.usableWidthM - b.usableLengthM * b.usableWidthM);
  const best = eligible[0];
  const lowConfidence = analysis.confidence === "low" || analysis.items.some((i) => i.confidence < 0.55);
  const warnings = [...analysis.warnings];
  if (!analysis.items.length) warnings.push("Nenhum item foi identificado; peça novas fotos ou encaminhe para atendimento.");
  if (lowConfidence) warnings.push("Confirme itens e dimensões antes de fechar a locação.");
  if (analysis.items.some((i) => !i.stackable)) warnings.push("Há itens marcados como não empilháveis.");
  if (!best) return {
    estimateId, status: "no_fit", algorithmVersion: ALGORITHM_VERSION, totalVolumeM3,
    estimatedFloorAreaM2, confidence: analysis.confidence, items: analysis.items,
    alternatives: boxes.filter((b) => b.available).sort((a, b) =>
      a.usableLengthM * a.usableWidthM - b.usableLengthM * b.usableWidthM).slice(0, 3),
    warnings: [...warnings, "Nenhum box disponível atende à área estimada; encaminhe para atendimento."],
  };
  const floorArea = best.usableLengthM * best.usableWidthM;
  return {
    estimateId, status: lowConfidence ? "needs_review" : "recommended",
    algorithmVersion: ALGORITHM_VERSION, totalVolumeM3, estimatedFloorAreaM2,
    confidence: analysis.confidence, items: analysis.items,
    recommendation: {
      box: best, floorUtilization: clamp(estimatedFloorAreaM2 / floorArea, 0, 1),
      remainingVolumeM3: Math.max(0, floorArea * best.usableHeightM - totalVolumeM3),
    },
    alternatives: eligible.slice(1, 4), warnings,
  };
}