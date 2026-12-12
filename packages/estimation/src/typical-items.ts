// Typical sizes of household items, in meters. One list for two uses:
// - the AI prompt (scale anchors when the photos give no better reference);
// - the estimator, which fills the measures when the customer adds an item by hand.

export interface TypicalItem {
  name: string;
  /** A × L × P: height, length (longest side on the floor) and width (the other side). */
  height: number; length: number; width: number;
  stackable: boolean;
  /** May be stored standing on its end or side, using less floor. */
  upright: boolean;
}

type Storage = "stack" | "upright" | undefined;
const item = (name: string, height: number, length: number, width: number, storage?: Storage): TypicalItem =>
  ({ name, height, length, width, stackable: storage === "stack", upright: storage === "upright" });

export const TYPICAL_ITEMS: readonly TypicalItem[] = [
  // Retractable and reclining sofas are measured closed, as they are stored.
  item("Sofá de 2 lugares", 0.9, 1.6, 0.9, "upright"), item("Sofá de 3 lugares", 0.9, 2.1, 0.9, "upright"),
  item("Sofá retrátil de 2 lugares", 1.0, 1.9, 1.0, "upright"), item("Sofá retrátil de 3 lugares", 1.0, 2.3, 1.0, "upright"),
  item("Sofá de canto", 0.9, 2.6, 1.6, "upright"),
  item("Poltrona", 0.9, 0.8, 0.8),
  item("Cama de casal com box", 0.6, 1.9, 1.4, "upright"), item("Cama queen com box", 0.6, 2.0, 1.6, "upright"),
  item("Cama de solteiro", 0.5, 1.9, 0.9, "upright"),
  item("Colchão de casal", 0.25, 1.9, 1.4, "upright"), item("Colchão de solteiro", 0.2, 1.9, 0.9, "upright"), item("Berço", 1.0, 1.3, 0.7),
  item("Guarda-roupa de 3 portas", 2.0, 1.2, 0.5), item("Guarda-roupa de 6 portas", 2.2, 2.4, 0.55),
  item("Cômoda", 0.9, 1.0, 0.5), item("Criado-mudo", 0.6, 0.5, 0.4),
  item("Geladeira duplex", 1.8, 0.7, 0.7), item("Geladeira simples", 1.5, 0.6, 0.65), item("Freezer horizontal", 0.9, 1.1, 0.7),
  item("Fogão de 4 bocas", 0.85, 0.5, 0.6), item("Máquina de lavar", 1.0, 0.6, 0.65), item("Micro-ondas", 0.3, 0.5, 0.4, "stack"),
  item("TV de 50 polegadas", 0.7, 1.15, 0.1),
  item("Mesa de jantar de 4 lugares", 0.75, 1.2, 0.8, "upright"), item("Mesa de jantar de 6 lugares", 0.75, 1.6, 0.9, "upright"),
  item("Cadeira", 0.9, 0.45, 0.5),
  item("Rack de sala", 0.5, 1.6, 0.4), item("Estante", 1.8, 0.8, 0.3), item("Escrivaninha", 0.75, 1.2, 0.6),
  item("Caixa de mudança pequena", 0.3, 0.4, 0.3, "stack"), item("Caixa de mudança média", 0.4, 0.5, 0.4, "stack"),
  item("Caixa de mudança grande", 0.5, 0.6, 0.5, "stack"),
  item("Mala grande", 0.75, 0.5, 0.3, "stack"), item("Bicicleta", 1.0, 1.7, 0.6, "upright"), item("Pneu de carro", 0.65, 0.65, 0.2, "stack"),
];

/** The typical item with this name (case and extra spaces ignored), if any. */
export function findTypicalItem(name: string): TypicalItem | undefined {
  const key = name.trim().replace(/\s+/g, " ").toLowerCase();
  return TYPICAL_ITEMS.find((typical) => typical.name.toLowerCase() === key);
}
