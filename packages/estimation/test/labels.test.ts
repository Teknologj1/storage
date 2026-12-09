import { test } from "node:test";
import assert from "node:assert/strict";
import { categoryLabel, confidenceLabel, formatNumber, statusLabel } from "../src/index.js";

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
