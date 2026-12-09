// Portuguese (pt-BR) labels for values that the API stores as stable codes.
import type { Confidence, EstimateResult } from "./model.js";

const STATUS_LABELS: Record<EstimateResult["status"], string> = {
  recommended: "Recomendado",
  needs_review: "Em revisão",
  no_fit: "Sem box compatível",
};
const CONFIDENCE_LABELS: Record<Confidence, string> = { low: "baixa", medium: "média", high: "alta" };

// Category codes used by the demo provider and by earlier analyses. New analyses already name items in Portuguese.
const CATEGORY_LABELS: Record<string, string> = {
  sofa: "Sofá", sofa_2_seats: "Sofá de 2 lugares", sofa_3_seats: "Sofá de 3 lugares", armchair: "Poltrona",
  box: "Caixa", small_box: "Caixa pequena", medium_box: "Caixa média", large_box: "Caixa grande",
  chair: "Cadeira", stool: "Banqueta", table: "Mesa", dining_table: "Mesa de jantar", coffee_table: "Mesa de centro",
  desk: "Escrivaninha", bed: "Cama", mattress: "Colchão", crib: "Berço", wardrobe: "Guarda-roupa", dresser: "Cômoda",
  nightstand: "Criado-mudo", cabinet: "Armário", bookshelf: "Estante", shelf: "Prateleira", rack: "Rack",
  refrigerator: "Geladeira", fridge: "Geladeira", freezer: "Freezer", stove: "Fogão", microwave: "Micro-ondas",
  washing_machine: "Máquina de lavar", dryer: "Secadora", dishwasher: "Lava-louças", tv: "Televisão", television: "Televisão",
  bicycle: "Bicicleta", motorcycle: "Moto", stroller: "Carrinho de bebê", suitcase: "Mala", rug: "Tapete",
  lamp: "Luminária", mirror: "Espelho", plant: "Planta", tools: "Ferramentas", tire: "Pneu", bag: "Sacola",
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status as EstimateResult["status"]] ?? status;
}

export function confidenceLabel(confidence: string): string {
  return CONFIDENCE_LABELS[confidence as Confidence] ?? confidence;
}

export function categoryLabel(category: string): string {
  const known = CATEGORY_LABELS[category.trim().toLowerCase().replace(/[\s-]+/g, "_")];
  if (known) return known;
  const text = category.replace(/_/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Number in Brazilian format, e.g. 4,56. */
export function formatNumber(value: number, digits = 2): string {
  return Number(value).toLocaleString("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
