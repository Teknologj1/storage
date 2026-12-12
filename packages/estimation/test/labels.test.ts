import { test } from "node:test";
import assert from "node:assert/strict";
import { categoryLabel, confidenceLabel, formatNumber, itemNameInText, statusLabel, storageFlags, storageLabel, storageMode, findTypicalItem } from "../src/index.js";

test("codes are shown in Portuguese", () => {
  assert.equal(categoryLabel("sofa_3_seats"), "Sofá de 3 lugares");
  assert.equal(categoryLabel("medium_box"), "Caixa média");
  assert.equal(categoryLabel("Bicycle"), "Bicicleta");
  assert.equal(categoryLabel("caixa de livros"), "Caixa de livros");
  assert.equal(statusLabel("recommended"), "Recomendado");
  assert.equal(statusLabel("needs_review"), "Em revisão");
  assert.equal(statusLabel("no_fit"), "Sem box compatível");
  assert.equal(confidenceLabel("medium"), "média");
});

test("numbers use the Brazilian decimal comma", () => {
  assert.equal(formatNumber(4.557), "4,56");
  assert.equal(formatNumber(1234.5, 1), "1.234,5");
});

test("how an item is stored: normal, standing up or piled up", () => {
  assert.equal(storageMode({ stackable: false }), "normal");
  assert.equal(storageMode({ stackable: false, upright: true }), "upright");
  assert.equal(storageMode({ stackable: true, upright: true }), "stack");
  assert.equal(storageLabel({ stackable: false, upright: true }), "Em pé");
  assert.equal(storageLabel({ stackable: true }), "Empilha");
  assert.deepEqual(storageFlags("upright"), { stackable: false, upright: true });
  assert.deepEqual(storageFlags("normal"), { stackable: false, upright: false });
  assert.equal(findTypicalItem("sofá retrátil de 2 lugares")?.upright, true);
  assert.equal(findTypicalItem("Geladeira duplex")?.upright, false);
});

test("item names inside a sentence", () => {
  assert.equal(itemNameInText("Sofá de 3 lugares"), "sofá de 3 lugares");
  assert.equal(itemNameInText("sofa_3_seats"), "sofá de 3 lugares");
  assert.equal(itemNameInText("TV de 50 polegadas"), "TV de 50 polegadas");
});
