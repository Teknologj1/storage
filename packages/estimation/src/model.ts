export type Confidence = "low" | "medium" | "high";
export interface PhotoAsset { assetId: string; sha256: string; view: "front" | "side" | "wide" | "unknown"; }
export interface DetectedItem {
  category: string; quantity: number;
  dimensionsM: { length: number; width: number; height: number };
  confidence: number; stackable: boolean; evidence: string;
  /** May be stored standing on its end or side to use less floor (sofas, mattresses, beds, tables, bicycles). */
  upright?: boolean;
}
export interface VisionAnalysis {
  provider: string; model: string; promptVersion: string;
  items: DetectedItem[]; confidence: Confidence; warnings: string[];
  /** Tokens billed by the AI provider for this analysis (audit only, to track cost per estimate). */
  usage?: { inputTokens: number; outputTokens: number };
}
export interface StorageBox {
  id: string; label: string; usableLengthM: number; usableWidthM: number;
  usableHeightM: number; doorWidthM: number; doorHeightM: number; available: boolean;
}
export interface EstimateRequest {
  tenantId: string; externalReference?: string; consentAccepted: boolean; photos: PhotoAsset[]; boxes: StorageBox[];
}
export interface EstimateResult {
  estimateId: string; createdAt?: string; status: "recommended" | "needs_review" | "no_fit";
  algorithmVersion: string; totalVolumeM3: number; estimatedFloorAreaM2: number;
  confidence: Confidence; items: DetectedItem[];
  recommendation?: { box: StorageBox; floorUtilization: number; remainingVolumeM3: number };
  alternatives: StorageBox[]; warnings: string[];
}