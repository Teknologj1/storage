import type { PhotoAsset, VisionAnalysis } from "@espaco/estimation";

export interface VisionAnalysisProvider {
  readonly providerName: string;
  analyze(input: { tenantId: string; photos: PhotoAsset[] }): Promise<VisionAnalysis>;
}

/** Local-only fixture; replace with a calibrated provider before serving real customers. */
export class DemoVisionProvider implements VisionAnalysisProvider {
  readonly providerName = "demo";
  async analyze(): Promise<VisionAnalysis> {
    return {
      provider: this.providerName, model: "fixture-v1", promptVersion: "demo-1",
      confidence: "medium",
      warnings: ["Resultado demonstrativo: a análise real das fotos ainda não está conectada."],
      items: [
        { category: "sofa_3_seats", quantity: 1, dimensionsM: { length: 2.1, width: 0.9, height: 0.9 }, confidence: 0.82, stackable: false, upright: true, evidence: "item de demonstração" },
        { category: "medium_box", quantity: 8, dimensionsM: { length: 0.6, width: 0.4, height: 0.4 }, confidence: 0.79, stackable: true, evidence: "item de demonstração" },
        { category: "chair", quantity: 4, dimensionsM: { length: 0.5, width: 0.5, height: 0.9 }, confidence: 0.73, stackable: true, evidence: "item de demonstração" },
        { category: "bicycle", quantity: 1, dimensionsM: { length: 1.8, width: 0.6, height: 1.1 }, confidence: 0.68, stackable: false, upright: true, evidence: "item de demonstração" },
      ],
    };
  }
}