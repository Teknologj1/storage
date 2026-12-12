import type { DetectedItem, EstimateResult, StorageBox, VisionAnalysis } from "./model.js";
import { itemNameInText } from "./labels.js";

// space-fit 0.2: the smallest box that holds the items, using the box height.
// - Items that may stand on end (sofas, mattresses, beds, tables, bicycles) take the placement with the least floor.
// - Stackable items (boxes, suitcases, stacked chairs) are piled up to the box height: they count by volume.
// - An item goes through the door by its two smallest sides, as it is carried.
// - An item must fit on the box floor in the placement chosen, and below its usable height.
export const ALGORITHM_VERSION = "space-fit-0.2.0";
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
/** Share of a box floor that items really use, leaving room for access and imperfect packing; calibrate with real move data. */
export const FLOOR_PACKING_FACTOR = 0.68;
/** Box height assumed for the item totals before a box is chosen (review screen, reports). */
export const REFERENCE_HEIGHT_M = 2.5;
const EPS = 1e-9;

/** Volume of one line of the inventory (all units). */
export const itemVolumeM3 = (i: DetectedItem) => i.dimensionsM.length * i.dimensionsM.width * i.dimensionsM.height * i.quantity;
/** Usable floor area and volume of a box. */
export const boxFloorAreaM2 = (b: StorageBox) => b.usableLengthM * b.usableWidthM;
export const boxVolumeM3 = (b: StorageBox) => b.usableLengthM * b.usableWidthM * b.usableHeightM;

/** How one unit stands in the box: its two floor sides and its height. */
interface Placement { floor: [number, number]; height: number; upright: boolean }

/** Which items may be stood up in this calculation (all that are marked upright, unless told otherwise). */
type StandUp = (item: DetectedItem) => boolean;
const anyUpright: StandUp = () => true;

/** As photographed, plus on its end or on its side when the item may stand (upright) and standing is allowed. */
function placementsOf(item: DetectedItem, standUp: boolean): Placement[] {
  const { length, width, height } = item.dimensionsM;
  const options: Placement[] = [{ floor: [length, width], height, upright: false }];
  if (item.upright && standUp) {
    options.push({ floor: [width, height], height: length, upright: true }); // on its end (a sofa on its arm)
    options.push({ floor: [length, height], height: width, upright: true }); // on its side or back (a mattress on its long edge)
  }
  return options;
}

/** Fits a floor of these sides (either way round), or any floor when no box is given. */
const fitsFloor = (p: Placement, floor?: [number, number]) => !floor ||
  (Math.min(...p.floor) <= Math.min(...floor) + EPS && Math.max(...p.floor) <= Math.max(...floor) + EPS);
const footprint = (p: Placement) => p.floor[0] * p.floor[1];

/** The placement with the least floor that fits the height (and the floor of the box, if given). */
function bestPlacement(item: DetectedItem, heightM: number, floor: [number, number] | undefined, standUp: boolean): Placement | undefined {
  return placementsOf(item, standUp)
    .filter((p) => p.height <= heightM + EPS && fitsFloor(p, floor))
    .sort((a, b) => footprint(a) - footprint(b) || Number(a.upright) - Number(b.upright))[0];
}

/**
 * Items that may stand up (sofas, mattresses, beds, tables) go through a door tilted, by their diagonal depth
 * (top of the backrest to the front of the seat), not by their bounding box: about 80% of the smallest side.
 * Rigid items (appliances, wardrobes) keep the full size. Calibrate with real moves.
 */
export const TILTED_DOOR_ALLOWANCE = 0.8;

/** An item goes through a door by its two smallest sides (carried with the longest side through the doorway). */
export function passesDoor(item: DetectedItem, box: StorageBox): boolean {
  const [a, b] = [item.dimensionsM.length, item.dimensionsM.width, item.dimensionsM.height].sort((x, y) => x - y) as [number, number, number];
  const smallest = item.upright ? a * TILTED_DOOR_ALLOWANCE : a;
  return smallest <= Math.min(box.doorWidthM, box.doorHeightM) + EPS && b <= Math.max(box.doorWidthM, box.doorHeightM) + EPS;
}

interface Space { fits: boolean; floorAreaM2: number }

/**
 * Floor the items need with this height: items standing alone use their best placement; stackable ones are piled
 * up to the height (volume / height, never less than the largest of them). With a box, also checks floor and door.
 */
function spaceFor(items: DetectedItem[], heightM: number, box?: StorageBox, standUp: StandUp = anyUpright): Space {
  const floor: [number, number] | undefined = box ? [box.usableLengthM, box.usableWidthM] : undefined;
  let alone = 0, stackedVolume = 0, stackedMin = 0, fits = true;
  for (const item of items.filter((i) => i.quantity > 0)) {
    if (box && !passesDoor(item, box)) fits = false;
    const placement = bestPlacement(item, heightM, floor, standUp(item));
    if (!placement) {
      fits = false;
      // Without a box (totals only): count it as photographed.
      if (!box) alone += item.dimensionsM.length * item.dimensionsM.width * item.quantity;
      continue;
    }
    if (item.stackable) {
      stackedVolume += itemVolumeM3(item);
      stackedMin = Math.max(stackedMin, footprint(placement));
    } else {
      alone += footprint(placement) * item.quantity;
    }
  }
  const stacked = stackedVolume > 0 ? Math.max(stackedVolume / heightM, stackedMin) : 0;
  return { fits, floorAreaM2: (alone + stacked) / FLOOR_PACKING_FACTOR };
}

/** Total volume of the items and the floor area they need, for a box of `heightM` usable height. */
export function estimateSpace(items: DetectedItem[], heightM = REFERENCE_HEIGHT_M): { totalVolumeM3: number; estimatedFloorAreaM2: number } {
  const totalVolumeM3 = items.reduce((sum, item) => sum + itemVolumeM3(item), 0);
  return { totalVolumeM3, estimatedFloorAreaM2: spaceFor(items, heightM).floorAreaM2 };
}

/** The items fit in this box: door, floor, height and floor area. Returns the floor they need in it. */
export function fitInBox(items: DetectedItem[], box: StorageBox, standUp: StandUp = anyUpright): Space {
  const space = spaceFor(items, box.usableHeightM, box, standUp);
  return { ...space, fits: space.fits && items.some((i) => i.quantity > 0) && space.floorAreaM2 <= boxFloorAreaM2(box) + EPS };
}

/**
 * The fewest items to stand up so that everything fits in this box: none when it fits lying down, otherwise
 * those that free the most floor first. Says how to store only when standing up is what makes the items fit.
 */
function itemsToStand(items: DetectedItem[], box: StorageBox): string[] {
  if (fitInBox(items, box, () => false).fits) return [];
  const floor: [number, number] = [box.usableLengthM, box.usableWidthM];
  const saving = (item: DetectedItem) => {
    const lying = bestPlacement(item, box.usableHeightM, floor, false);
    const standing = bestPlacement(item, box.usableHeightM, floor, true)!;
    return lying ? (footprint(lying) - footprint(standing)) * item.quantity : Infinity;
  };
  const candidates = items.filter((item) => item.upright && !item.stackable && item.quantity > 0 &&
    bestPlacement(item, box.usableHeightM, floor, true)?.upright)
    .map((item) => ({ item, saving: saving(item) }))
    .sort((a, b) => b.saving - a.saving);
  const stood = new Set<DetectedItem>();
  for (const { item } of candidates) {
    stood.add(item);
    if (fitInBox(items, box, (i) => stood.has(i)).fits) break;
  }
  return [...new Set([...stood].map((item) => itemNameInText(item.category)))];
}

const bySize = (a: StorageBox, b: StorageBox) => boxFloorAreaM2(a) - boxFloorAreaM2(b) || boxVolumeM3(a) - boxVolumeM3(b);

export function recommendBox(estimateId: string, analysis: VisionAnalysis, boxes: StorageBox[]): EstimateResult {
  const totalVolumeM3 = analysis.items.reduce((sum, item) => sum + itemVolumeM3(item), 0);
  const eligible = boxes.filter((b) => b.available)
    .map((box) => ({ box, space: fitInBox(analysis.items, box) }))
    .filter((candidate) => candidate.space.fits)
    .sort((a, b) => bySize(a.box, b.box));
  const best = eligible[0];
  const lowConfidence = analysis.confidence === "low" || analysis.items.some((i) => i.confidence < 0.55);
  const warnings = [...analysis.warnings];
  if (!analysis.items.length) warnings.push("Nenhum item foi identificado; peça novas fotos ou encaminhe para atendimento.");
  if (lowConfidence) warnings.push("Confirme itens e dimensões antes de fechar a locação.");
  if (!best) {
    // No box holds everything: show the floor they need in the tallest available box.
    const tallest = Math.max(REFERENCE_HEIGHT_M, ...boxes.filter((b) => b.available).map((b) => b.usableHeightM));
    return {
      estimateId, status: "no_fit", algorithmVersion: ALGORITHM_VERSION, totalVolumeM3,
      estimatedFloorAreaM2: spaceFor(analysis.items, tallest).floorAreaM2, confidence: analysis.confidence, items: analysis.items,
      alternatives: boxes.filter((b) => b.available).sort(bySize).slice(0, 3),
      warnings: [...warnings, "Nenhum box disponível atende à área estimada; encaminhe para atendimento."],
    };
  }
  const standing = itemsToStand(analysis.items, best.box);
  if (standing.length) warnings.push("Para caber no " + best.box.label + ", guarde em pé (apoiado na lateral): " + standing.join(", ") + ".");
  const floorArea = boxFloorAreaM2(best.box);
  return {
    estimateId, status: lowConfidence ? "needs_review" : "recommended",
    algorithmVersion: ALGORITHM_VERSION, totalVolumeM3, estimatedFloorAreaM2: best.space.floorAreaM2,
    confidence: analysis.confidence, items: analysis.items,
    recommendation: {
      box: best.box, floorUtilization: clamp(best.space.floorAreaM2 / floorArea, 0, 1),
      remainingVolumeM3: Math.max(0, boxVolumeM3(best.box) - totalVolumeM3),
    },
    alternatives: eligible.slice(1, 4).map((candidate) => candidate.box), warnings,
  };
}
