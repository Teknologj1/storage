import type { StorageBox } from "@espaco/estimation";

/** Boxes of the demonstration operation (seeded when its catalog is empty; also the default catalog of the vision evaluation). */
export const DEMO_BOXES: StorageBox[] = [
  { id: "box-p", label: "Box P · 3 m²", usableLengthM: 1.5, usableWidthM: 2, usableHeightM: 2.5, doorWidthM: 0.9, doorHeightM: 2, available: true },
  { id: "box-m", label: "Box M · 6 m²", usableLengthM: 2, usableWidthM: 3, usableHeightM: 2.5, doorWidthM: 1.2, doorHeightM: 2, available: true },
  { id: "box-g", label: "Box G · 9 m²", usableLengthM: 3, usableWidthM: 3, usableHeightM: 2.8, doorWidthM: 1.5, doorHeightM: 2.4, available: true },
];
