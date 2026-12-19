import { applyBrand, type Brand } from "./brand.js";
import { prepareImage } from "./photos.js";
import { STORAGE_MODES, TYPICAL_ITEMS, boxFloorAreaM2, boxVolumeM3, categoryLabel, estimateSpace, findTypicalItem, formatNumber, itemVolumeM3, statusLabel, storageFlags, storageLabel, storageMode, type StorageMode } from "@espaco/estimation";
const API = "/api";
// The team panel never runs inside another site: a page around it could disguise clicks (the server also says so in its headers).
if (window.self !== window.top) {
  document.documentElement.style.display = "none";
  throw new Error("O painel da equipe não abre dentro de outro site.");
}
const $ = (selector: string) => document.querySelector(selector) as HTMLElement;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
let boxes: any[] = [];
let estimates: any[] = [];
/** Operation of the signed-in operator; the API checks it against the login. */
let tenantId = "";
// ---------------------------------------------------------------------------
// Units (matriz and filiais). Lists show every unit or the one picked at the top; the catalog and the team's
// estimates use the picked unit (the matriz when "Todas"). Filial staff only ever see their own unit.
interface Unit { id: string; name: string; kind: "matriz" | "filial"; whatsapp: string | null; address?: string | null; customerPath: string }
let units: Unit[] = [];
let myUnitId: string | null = null;
let pickedUnit = "";
const MAIN_UNIT = "matriz";
const workUnit = () => myUnitId ?? (pickedUnit || MAIN_UNIT);
const unitName = (id: string | null | undefined) => units.find((u) => u.id === id)?.name ?? (id === MAIN_UNIT ? "Matriz" : id ?? "");
const multiUnit = () => units.length > 1;
/** ?unitId= for the lists: the picked unit, or nothing for all of them (the API forces filial staff to theirs). */
const listUnitParam = () => !myUnitId && pickedUnit ? "unitId=" + encodeURIComponent(pickedUnit) : "";
const unitSmall = (id: string | undefined) => multiUnit() && id ? "<small>" + esc(unitName(id)) + "</small>" : "";
/** Box measures without forced decimals: 1,5 · 2 · 2,5. */
const meters = (value: number) => Number(value).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
/** Monthly price of a box: "R$ 349,90/mês". */
const brl = (value: number) => Number(value).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) + "/mês";
/** Price of a box in today's catalog (prices are never stored in estimates); "" when it has none. */
function boxPriceRow(box: { id: string } | undefined): string {
  const price = box ? boxes.find((b) => b.id === box.id)?.monthlyPrice : null;
  return typeof price === "number" ? '<dt>Preço</dt><dd>' + brl(price) + ' <span class="muted">(catálogo atual)</span></dd>' : "";
}

class ApiError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, message: string) { super(message); }
}
async function api(path: string, init: RequestInit = {}): Promise<any> {
  const headers = new Headers(init.headers);
  if (tenantId) headers.set("x-tenant-id", tenantId);
  const response = await fetch(API + path, { ...init, headers });
  const text = await response.text();
  let data: any;
  try { data = text ? JSON.parse(text) : {}; }
  catch { throw new ApiError(response.status, undefined, "A API respondeu de forma inesperada (HTTP " + response.status + ")."); }
  if (!response.ok) throw new ApiError(response.status, data.error, data.message ?? data.error ?? "Falha na API (HTTP " + response.status + ")");
  return data;
}
/** A 401 means the session ended: go back to the login screen. Other errors are shown where they happened. */
function handleFailure(error: unknown, fallback: string): void {
  if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
  if (error instanceof ApiError && error.code === "password_change_required") { requirePasswordChange(); return; }
  if (error instanceof ApiError && error.code === "subscription_overdue") { void checkBilling(); return; }
  alert(error instanceof Error ? error.message : fallback);
}

function go(view: string): void {
  // Someone who signed in with a temporary password only sees Minha conta until they choose their own.
  if (document.body.classList.contains("must-change")) view = "account";
  // Subscription overdue: only the payment screen and Minha conta.
  if (document.body.classList.contains("is-blocked") && view !== "account") view = "blocked";
  if ((view === "team" || view === "operation" || view === "units") && !document.body.classList.contains("is-owner")) view = "home";
  if ((view === "companies" || view === "plans" || view === "aicompare") && !document.body.classList.contains("platform-admin")) view = "home";
  document.querySelectorAll(".view").forEach((el) => el.classList.toggle("active", el.id === view));
  document.querySelectorAll("[data-view]").forEach((el) => el.classList.toggle("active", el.getAttribute("data-view") === view));
  $("#moreOpen").classList.toggle("active", MORE_VIEWS.includes(view));
  const names: Record<string, string> = { home: "Visão geral", quotes: "Cotações", estimate: "Estimar para um cliente", boxes: "Catálogo de boxes", history: "Histórico", operation: "Operação", team: "Equipe", units: "Unidades", companies: "Empresas", plans: "Planos", aicompare: "Comparar IA", share: "Link e site", account: "Minha conta", blocked: "Acesso suspenso" };
  $("#crumb").textContent = names[view] ?? "Boxly";
  document.title = (names[view] ? names[view] + " · " : "") + "Boxly";
  if (view === "boxes") renderBoxes();
  if (view === "history") renderHistory();
  if (view === "team") void loadTeam();
  if (view === "quotes") void loadQuotes();
  if (view === "operation") void loadOperation();
  if (view === "share") renderShare();
  if (view === "units") { renderUnits(); void loadUnits().then(renderUnits); }
  if (view === "companies") void loadCompanies();
  if (view === "plans") void loadPlans().then(renderPlans);
  if (view === "aicompare") void loadCompare();
  if (view === "account") ($("#passwordMsg") as HTMLElement).hidden = true;
}
document.querySelectorAll<HTMLElement>("[data-view]").forEach((el) => el.addEventListener("click", () => { closeMore(); go(el.dataset.view!); }));
// Phone: the four main screens in the bar, the rest under Mais.
const MORE_VIEWS = ["history", "share", "units", "team", "operation", "companies", "plans", "aicompare", "account"];
function closeMore(): void { $("#moreSheet").hidden = true; $("#moreOpen").setAttribute("aria-expanded", "false"); }
$("#moreOpen").addEventListener("click", () => {
  const open = $("#moreSheet").hidden;
  $("#moreSheet").hidden = !open;
  $("#moreOpen").setAttribute("aria-expanded", String(open));
});
$("#moreClose").addEventListener("click", closeMore);
$("#moreSheet").addEventListener("click", (event) => { if (event.target === event.currentTarget) closeMore(); });
$("#customerNavMobile").addEventListener("click", closeMore);
document.querySelectorAll<HTMLElement>("[data-go]").forEach((el) => el.addEventListener("click", () => go(el.dataset.go!)));

/** Free count of a size with − and + (a box rented or vacated); "sem controle" when the unit does not track it. */
function stockLine(b: any): string {
  const total = typeof b.totalCount === "number" ? b.totalCount : null;
  if (typeof b.freeCount !== "number") return '<span class="stockline">' + (total === null ? "Livres: sem controle" : total + " no total · livres: sem controle") + '</span>';
  const full = total !== null && b.freeCount >= total;
  return '<span class="stockline">' + b.freeCount + (b.freeCount === 1 ? " livre" : " livres") + (total === null ? "" : " de " + total) +
    ' <button class="btn light stock" type="button" data-id="' + esc(b.id) + '" data-delta="-1" title="Um box alugado"' + (b.freeCount === 0 ? " disabled" : "") + '>−1</button>' +
    '<button class="btn light stock" type="button" data-id="' + esc(b.id) + '" data-delta="1" title="Um box liberado"' + (full ? " disabled" : "") + '>+1</button></span>';
}
const offerable = (b: any) => b.available && b.freeCount !== 0;
/** Totals of the unit: only sizes with both counts filled in enter the occupancy rate. */
function stockTotals(list: any[]): { total: number; free: number; tracked: number; missing: number } {
  const tracked = list.filter((b) => typeof b.totalCount === "number" && typeof b.freeCount === "number");
  return {
    total: tracked.reduce((sum, b) => sum + b.totalCount, 0), free: tracked.reduce((sum, b) => sum + b.freeCount, 0),
    tracked: tracked.length, missing: list.length - tracked.length,
  };
}
function renderStockSummary(): void {
  const t = stockTotals(boxes);
  $("#stockSummary").hidden = t.tracked === 0;
  $("#homeStock").textContent = t.tracked ? t.free + " de " + t.total + " boxes livres" : "";
  if (!t.tracked) return;
  const unit = units.find((u) => u.id === workUnit());
  $("#stockSummaryTitle").textContent = "Ocupação" + (units.length > 1 && unit ? " · " + unit.name : "");
  $("#stockTotal").textContent = String(t.total);
  $("#stockFree").textContent = String(t.free);
  $("#stockRented").textContent = String(t.total - t.free);
  $("#stockRate").textContent = t.total ? formatNumber((100 * (t.total - t.free)) / t.total, 0) + "%" : "—";
  $("#stockSummaryNote").textContent = t.missing
    ? t.missing + (t.missing === 1 ? " tamanho está" : " tamanhos estão") + " sem total ou sem livres preenchidos e não entram na conta."
    : "Use −1 quando um box for alugado e +1 quando for liberado: a recomendação para o cliente só indica tamanhos com box livre.";
}
function renderBoxes(): void {
  $("#boxCount").textContent = String(boxes.filter(offerable).length);
  renderStockSummary();
  $("#boxRows").innerHTML = boxes.map((b) => '<tr><td><strong>' + esc(b.label) + '</strong><br><span class="muted">' + esc(b.id) + '</span>' +
    (typeof b.monthlyPrice === "number" ? '<span class="boxprice">' + brl(b.monthlyPrice) + '</span>' : '<span class="boxprice none">Sem preço</span>') + '</td><td>' +
    meters(b.usableLengthM) + ' × ' + meters(b.usableWidthM) + ' × ' + meters(b.usableHeightM) + ' m</td><td>' + formatNumber(boxFloorAreaM2(b), 1) +
    ' m²</td><td>' + formatNumber(boxVolumeM3(b), 1) + ' m³</td><td>' + meters(b.doorWidthM) + ' × ' + meters(b.doorHeightM) + ' m</td><td><span class="badge ' + (offerable(b) ? "" : "off") + '">' +
    (!b.available ? "Pausado" : b.freeCount === 0 ? "Sem box livre" : "Disponível") + '</span>' + stockLine(b) + '</td><td><button class="btn light toggle" data-id="' + esc(b.id) + '">' +
    (b.available ? "Pausar" : "Ativar") + '</button> <button class="btn light edit" data-id="' + esc(b.id) + '">Editar</button> <button class="btn light remove" data-id="' + esc(b.id) + '">Remover</button></td></tr>').join("");
  document.querySelectorAll<HTMLButtonElement>("#boxRows .stock").forEach((button) => button.addEventListener("click", () => void changeStock(button)));
  document.querySelectorAll<HTMLButtonElement>("#boxRows .edit").forEach((button) => button.addEventListener("click", () => startBoxEdit(button.dataset.id!)));
  document.querySelectorAll<HTMLButtonElement>(".toggle").forEach((button) => button.addEventListener("click", async () => {
    boxes = boxes.map((b) => b.id === button.dataset.id ? { ...b, available: !b.available } : b);
    await saveBoxes();
  }));
  // Removing replaces the example boxes with the real catalog; to change a size, remove it and add it again.
  // Estimates already made keep the box they recommended.
  document.querySelectorAll<HTMLButtonElement>(".remove").forEach((button) => button.addEventListener("click", async () => {
    const box = boxes.find((b) => b.id === button.dataset.id);
    if (!box) return;
    if (boxes.length === 1) { alert("O catálogo precisa de pelo menos um box. Cadastre outro antes de remover este."); return; }
    if (!confirm("Remover o box \"" + box.label + "\" do catálogo? As estimativas já feitas não mudam.")) return;
    boxes = boxes.filter((b) => b.id !== box.id);
    await saveBoxes();
  }));
}
/** Recommended box with its usable floor area and volume. */
function boxCell(e: any): string {
  const box = e.recommendation?.box;
  if (!box) return "Atendimento";
  return '<strong>' + esc(box.label) + '</strong><small>' + formatNumber(boxFloorAreaM2(box), 1) + ' m² · ' + formatNumber(boxVolumeM3(box), 1) + ' m³</small>';
}
const ORIGIN = { customer: "Cliente (link)", team: "Equipe" } as Record<string, string>;
const quoteCell = (e: any) => e.quote ? '<strong>' + esc(e.quote.code) + '</strong><small>' + esc(QUOTE_STATUS[e.quote.status] ?? e.quote.status) + '</small>' : '<span class="muted">—</span>';
/** One estimate per row (home and history); the whole row opens the estimate. */
function estimateRows(list: any[]): string {
  return list.map((e) => '<tr data-estimate="' + esc(e.estimateId) + '"><td>' + (e.createdAt ? esc(dateTime(e.createdAt)) : "—") + '</td><td>' +
    esc(ORIGIN[e.origin] ?? "—") + unitSmall(e.unitId) + '</td><td>' + e.items.length + (e.items.length === 1 ? " item" : " itens") + '<small>' + formatNumber(e.estimatedFloorAreaM2) + ' m² · ' +
    formatNumber(e.totalVolumeM3) + ' m³</small></td><td>' + boxCell(e) + '</td><td><span class="badge">' + esc(statusLabel(e.status)) + '</span></td><td>' + quoteCell(e) +
    '</td><td><button class="btn light" type="button">Abrir</button></td></tr>').join("");
}
function bindEstimateRows(selector: string): void {
  document.querySelectorAll<HTMLElement>(selector + " [data-estimate]").forEach((row) => row.addEventListener("click", () => void openEstimate(row.dataset.estimate!)));
}
function renderHistory(): void {
  const filter = ($("#historyFilter") as HTMLSelectElement).value;
  const words = ($("#historySearch") as HTMLInputElement).value.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/\s+/).filter(Boolean);
  const text = (e: any) => [e.quote?.code, e.recommendation?.box.label, ...(e.items ?? []).map((item: any) => categoryLabel(item.category))]
    .filter(Boolean).join(" ").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const shown = estimates.filter((e) =>
    (filter !== "quote" || e.quote) && (filter !== "noquote" || !e.quote) && (filter !== "customer" || e.origin === "customer") &&
    (filter !== "team" || e.origin === "team") && (filter !== "nofit" || e.status === "no_fit") &&
    words.every((word) => text(e).includes(word)));
  $("#historyRows").innerHTML = estimateRows(shown) || '<tr><td colspan="7" class="muted">' +
    (estimates.length ? "Nenhuma estimativa encontrada com esse filtro." : "Nenhuma estimativa registrada.") + '</td></tr>';
  bindEstimateRows("#historyRows");
}
$("#historySearch").addEventListener("input", renderHistory);
$("#historyFilter").addEventListener("change", renderHistory);
function renderHome(): void {
  $("#boxCount").textContent = String(boxes.filter(offerable).length);
  renderStockSummary();
  $("#estimateCount").textContent = String(estimates.length);
  // The API lists estimates newest first.
  $("#recentRows").innerHTML = estimateRows(estimates.slice(0, 5)) || '<tr><td colspan="7" class="muted">Nenhuma estimativa por enquanto.</td></tr>';
  bindEstimateRows("#recentRows");
}
async function refreshEstimates(): Promise<void> {
  try {
    estimates = await api("/v1/estimates" + (listUnitParam() ? "?" + listUnitParam() : ""));
    renderHome(); renderHistory();
  } catch (error) { handleFailure(error, "Falha ao atualizar o histórico"); }
}

/** Estimate detail (Histórico): numbers, box, items and how to store them, notes, and a link to its quote. */
async function openEstimate(id: string, fresh = false): Promise<void> {
  go("history");
  const detail = $("#estimateDetail");
  detail.hidden = false;
  let e = fresh ? undefined : estimates.find((item) => item.estimateId === id);
  if (!e) {
    detail.innerHTML = '<p class="muted">Carregando estimativa...</p>';
    try { e = await api("/v1/estimates/" + encodeURIComponent(id)); }
    catch (error) {
      if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
      detail.innerHTML = '<p class="formmsg">' + esc(error instanceof Error ? error.message : "Não foi possível abrir a estimativa.") + '</p>';
      return;
    }
  }
  const box = e.recommendation?.box;
  const used = box ? Math.min(100, Math.round(e.estimatedFloorAreaM2 / boxFloorAreaM2(box) * 100)) : null;
  const items = itemRows(e.items ?? []);
  detail.innerHTML =
    '<div class="qhead"><div><div class="muted">Estimativa de ' + (e.createdAt ? esc(dateTime(e.createdAt)) : "—") + (e.origin ? ' · ' + esc(ORIGIN[e.origin] ?? "") : "") +
    (multiUnit() && e.unitId ? ' · ' + esc(unitName(e.unitId)) : "") + '</div>' +
    '<div class="qtitle">' + esc(box?.label ?? "Sem box compatível") + '</div></div><div class="linkrow">' +
    (e.quote ? '<button class="btn" type="button" id="estimateQuote">Abrir cotação ' + esc(e.quote.code) + '</button>' : '<span class="muted">Sem pedido de cotação</span>') +
    '<button class="btn light" type="button" id="closeEstimate">Fechar</button></div></div>' +
    '<div class="qgrid"><div><h3>Resultado</h3><dl class="kv"><dt>Situação</dt><dd>' + esc(statusLabel(e.status)) + '</dd><dt>Área dos itens</dt><dd>' + formatNumber(e.estimatedFloorAreaM2) +
    ' m²</dd><dt>Volume</dt><dd>' + formatNumber(e.totalVolumeM3) + ' m³</dd>' +
    (box ? '<dt>Box</dt><dd>' + formatNumber(boxFloorAreaM2(box), 1) + ' m² · ' + formatNumber(boxVolumeM3(box), 1) + ' m³ · ocupa cerca de ' + used + '% do piso</dd>' : "") + boxPriceRow(box) +
    (e.quote ? '<dt>Cotação</dt><dd>' + esc(e.quote.code) + ' · ' + esc(QUOTE_STATUS[e.quote.status] ?? e.quote.status) + '</dd>' : "") + '</dl>' +
    (e.warnings ?? []).map((warning: string) => '<p class="muted qnote">' + esc(warning) + '</p>').join("") +
    '<h3 style="margin-top:18px">Fotos</h3><div id="estimatePhotos"><p class="muted">Carregando fotos...</p></div></div>' +
    '<div id="estimateItems">' + itemsBlock("Itens", items) + '</div></div>';
  $("#closeEstimate").addEventListener("click", () => { detail.hidden = true; detail.replaceChildren(); });
  if (e.quote) {
    const quoteId = e.quote.id;
    $("#estimateQuote").addEventListener("click", () => { go("quotes"); void openQuote(quoteId); });
  }
  wireItemEditing($("#estimateItems"), id, e.items ?? [], () => openEstimate(id, true), "Itens");
  detail.scrollIntoView({ behavior: "smooth", block: "start" });
  void showEstimatePhotos(id);
}
async function showEstimatePhotos(id: string): Promise<void> {
  const box = document.getElementById("estimatePhotos");
  if (!box) return;
  try {
    const data = await api("/v1/estimates/" + encodeURIComponent(id) + "/photos");
    const url = (assetId: string) => API + "/v1/estimates/" + encodeURIComponent(id) + "/photos/" + encodeURIComponent(assetId) + "?tenantId=" + encodeURIComponent(tenantId);
    box.innerHTML = data.photoIds.length
      ? '<div class="photos">' + data.photoIds.map((assetId: string, i: number) => '<a href="' + esc(url(assetId)) + '" target="_blank" rel="noopener" title="Abrir foto ' + (i + 1) + '"><img src="' + esc(url(assetId)) + '" alt="Foto ' + (i + 1) + '" loading="lazy"></a>').join("") + '</div>' +
        '<p class="muted">Guardadas por 24 horas, ou 30 dias quando o cliente pede cotação.</p>'
      : '<p class="muted">' + (data.photoCount ? "As fotos já foram excluídas pelo prazo de guarda." : "Estimativa feita sem fotos (lista preenchida à mão).") + '</p>';
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    box.innerHTML = '<p class="muted">Não foi possível carregar as fotos.</p>';
  }
}
async function changeStock(button: HTMLButtonElement): Promise<void> {
  button.disabled = true;
  try {
    const result = await api("/v1/boxes/stock", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ unitId: workUnit(), boxId: button.dataset.id, delta: Number(button.dataset.delta) }) });
    boxes = boxes.map((b) => b.id === result.boxId ? { ...b, freeCount: result.freeCount } : b);
    renderBoxes(); renderHome();
  } catch (error) { handleFailure(error, "Falha ao atualizar os boxes livres"); button.disabled = false; }
}
async function saveBoxes(): Promise<void> {
  try {
    const saved = await api("/v1/boxes", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ tenantId, unitId: workUnit(), boxes }) });
    boxes = saved.boxes;
    renderBoxes(); renderHome();
  } catch (error) { handleFailure(error, "Falha ao salvar boxes"); }
}
// Live area and volume while a box is typed in.
$("#boxForm").addEventListener("input", () => {
  const data = new FormData($("#boxForm") as HTMLFormElement);
  const [length, width, height] = ["length", "width", "height"].map((name) => Number(data.get(name)));
  const preview = $("#boxPreview");
  if (!(length! > 0 && width! > 0)) { preview.textContent = "Área e volume aparecem aqui."; return; }
  preview.textContent = "Área " + formatNumber(length! * width!, 1) + " m²" + (height! > 0 ? " · Volume " + formatNumber(length! * width! * height!, 1) + " m³" : "");
});
// Editing a box fills the form with its sizes; the ID stays (estimates already made keep the box they recommended).
let editingBoxId: string | null = null;
function startBoxEdit(id: string): void {
  const box = boxes.find((b) => b.id === id);
  if (!box) return;
  editingBoxId = id;
  const form = $("#boxForm") as HTMLFormElement;
  const set = (name: string, value: string | number) => { (form.elements.namedItem(name) as HTMLInputElement).value = String(value); };
  set("id", box.id); set("label", box.label); set("length", box.usableLengthM); set("width", box.usableWidthM);
  set("height", box.usableHeightM); set("doorWidth", box.doorWidthM); set("doorHeight", box.doorHeightM);
  set("price", typeof box.monthlyPrice === "number" ? box.monthlyPrice : "");
  set("free", typeof box.freeCount === "number" ? box.freeCount : "");
  set("total", typeof box.totalCount === "number" ? box.totalCount : "");
  (form.elements.namedItem("id") as HTMLInputElement).readOnly = true;
  form.closest(".card")!.querySelector("h2")!.textContent = "Editar " + box.label;
  $("#boxSubmit").textContent = "Salvar alterações";
  $("#boxCancel").hidden = false;
  form.dispatchEvent(new Event("input"));
  form.scrollIntoView({ behavior: "smooth", block: "center" });
  (form.elements.namedItem("label") as HTMLInputElement).focus();
}
function endBoxEdit(): void {
  editingBoxId = null;
  const form = $("#boxForm") as HTMLFormElement;
  form.reset();
  (form.elements.namedItem("id") as HTMLInputElement).readOnly = false;
  form.closest(".card")!.querySelector("h2")!.textContent = "Adicionar box";
  $("#boxSubmit").textContent = "Salvar box";
  $("#boxCancel").hidden = true;
  $("#boxPreview").textContent = "Área e volume aparecem aqui.";
}
$("#boxCancel").addEventListener("click", endBoxEdit);
const countField = (data: FormData, name: string): number | null =>
  String(data.get(name) ?? "").trim() === "" ? null : Math.max(0, Math.round(Number(data.get(name))));
$("#boxForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const box = {
    id: String(data.get("id")), label: String(data.get("label")),
    usableLengthM: Number(data.get("length")), usableWidthM: Number(data.get("width")),
    usableHeightM: Number(data.get("height")), doorWidthM: Number(data.get("doorWidth")),
    doorHeightM: Number(data.get("doorHeight")), available: true,
    monthlyPrice: Number(data.get("price")) > 0 ? Math.round(Number(data.get("price")) * 100) / 100 : null,
    freeCount: countField(data, "free"),
    totalCount: countField(data, "total"),
  };
  if (box.freeCount !== null && box.totalCount !== null && box.freeCount > box.totalCount) {
    alert("Há mais boxes livres (" + box.freeCount + ") do que o total (" + box.totalCount + "). Confira os números.");
    return;
  }
  if (editingBoxId) {
    const previous = boxes.find((b) => b.id === editingBoxId);
    boxes = boxes.map((b) => b.id === editingBoxId ? { ...box, id: editingBoxId!, available: previous?.available ?? true } : b);
    await saveBoxes(); endBoxEdit();
    return;
  }
  if (boxes.some((b) => b.id === box.id)) { alert("Já existe um box com esse ID."); return; }
  boxes.push(box); await saveBoxes(); form.reset();
  $("#boxPreview").textContent = "Área e volume aparecem aqui.";
});
document.addEventListener("space-estimate-created", () => void refreshEstimates());

// ---------------------------------------------------------------------------
// Session
interface Billing { paidUntil: string | null; daysLeft: number | null; blocked: boolean; plan?: string | null; planName?: string | null; planPrice?: number | null; paymentUrl?: string | null }
interface SessionInfo {
  user: { email: string; mustChangePassword?: boolean; platformAdmin?: boolean };
  tenant: { id: string; name: string; role: string; unitId?: string | null; customerPath?: string; billing?: Billing };
}
let current: SessionInfo | undefined;

function showLogin(message?: string): void {
  tenantId = "";
  current = undefined;
  document.body.classList.add("signed-out");
  document.body.classList.remove("is-owner", "must-change", "platform-admin", "multi-unit");
  units = []; myUnitId = null; pickedUnit = "";
  $("#companyResult").hidden = true;
  ($("#companyMessage") as HTMLTextAreaElement).value = "";
  // A temporary password shown in Equipe must not stay on screen for the next person.
  $("#teamResult").hidden = true;
  ($("#teamMessage") as HTMLTextAreaElement).value = "";
  // Nor the customers' contacts from Cotações.
  quotes = [];
  tenantInfo = undefined;
  $("#quoteDetail").hidden = true;
  $("#quoteDetail").replaceChildren();
  $("#quoteRows").innerHTML = "";
  showNewQuotes(0);
  const error = $("#loginError");
  error.hidden = !message;
  error.textContent = message ?? "";
  document.title = "Área da equipe · Boxly";
  showLoginCard("#loginForm");
  ($("#loginEmail") as HTMLInputElement).focus();
}
/** The login page shows one card at a time: Entrar, Esqueci minha senha or Criar nova senha. */
function showLoginCard(id: "#loginForm" | "#forgotForm" | "#resetForm"): void {
  for (const card of ["#loginForm", "#forgotForm", "#resetForm"]) $(card).hidden = card !== id;
}
$("#forgotOpen").addEventListener("click", () => {
  ($("#forgotEmail") as HTMLInputElement).value = ($("#loginEmail") as HTMLInputElement).value;
  $("#forgotMsg").hidden = true;
  showLoginCard("#forgotForm");
  ($("#forgotEmail") as HTMLInputElement).focus();
});
document.querySelectorAll<HTMLButtonElement>("[data-back-login]").forEach((button) => button.addEventListener("click", () => {
  if (location.search.includes("redefinir=")) history.replaceState(null, "", location.pathname);
  showLoginCard("#loginForm");
  ($("#loginEmail") as HTMLInputElement).focus();
}));
function loginCardMessage(selector: string, text: string, kind: "error" | "ready" | "" = ""): void {
  const box = $(selector);
  box.className = "callout" + (kind ? " " + kind : "");
  box.textContent = text;
  box.hidden = !text;
}
$("#forgotForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = (event.currentTarget as HTMLFormElement).querySelector("button[type=submit]") as HTMLButtonElement;
  const email = ($("#forgotEmail") as HTMLInputElement).value.trim();
  if (!email) { loginCardMessage("#forgotMsg", "Informe o e-mail da sua conta.", "error"); return; }
  button.disabled = true;
  try {
    const answer = await api("/v1/auth/forgot", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
    loginCardMessage("#forgotMsg", answer.message, "ready");
  } catch (error) {
    loginCardMessage("#forgotMsg", error instanceof Error ? error.message : "Não foi possível enviar o link.", "error");
  } finally { button.disabled = false; }
});
/** Token of the reset link (/equipe/?redefinir=...), kept only while the form is open. */
let resetToken = "";
async function openReset(token: string): Promise<void> {
  resetToken = token;
  document.body.classList.add("signed-out");
  showLoginCard("#resetForm");
  loginCardMessage("#resetMsg", "", "error");
  try {
    const { email } = await api("/v1/auth/reset/check", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
    $("#resetWho").textContent = "Escolha uma senha nova para " + email + ".";
    ($("#resetPassword") as HTMLInputElement).focus();
  } catch (error) {
    history.replaceState(null, "", location.pathname);
    showLoginCard("#forgotForm");
    loginCardMessage("#forgotMsg", error instanceof Error ? error.message : "Este link não vale mais.", "error");
  }
}
$("#resetForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const button = form.querySelector("button[type=submit]") as HTMLButtonElement;
  const newPassword = ($("#resetPassword") as HTMLInputElement).value;
  if (newPassword !== ($("#resetConfirm") as HTMLInputElement).value) { loginCardMessage("#resetMsg", "As duas senhas não são iguais.", "error"); return; }
  button.disabled = true;
  try {
    const session = await api("/v1/auth/reset", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: resetToken, newPassword }) });
    resetToken = "";
    form.reset();
    history.replaceState(null, "", location.pathname);
    if (!session.user) { showLogin("Senha alterada. Entre com a nova senha."); return; }
    applySession(session);
    await loadData();
  } catch (error) {
    loginCardMessage("#resetMsg", error instanceof Error ? error.message : "Não foi possível salvar a nova senha.", "error");
  } finally { button.disabled = false; }
});
function applySession(session: SessionInfo): void {
  current = session;
  tenantId = session.tenant.id;
  document.body.classList.remove("signed-out");
  document.body.classList.toggle("is-owner", session.tenant.role === "owner");
  document.body.classList.toggle("must-change", session.user.mustChangePassword === true);
  document.body.classList.toggle("platform-admin", session.user.platformAdmin === true);
  myUnitId = session.tenant.unitId ?? null;
  $("#who").textContent = session.user.email;
  $("#accountEmail").textContent = session.user.email;
  $("#tenantName").textContent = session.tenant.name;
  $("#homeTitle").textContent = session.tenant.name;
  document.querySelector("space-estimator")?.setAttribute("tenant-id", tenantId);
  const link = location.origin + (session.tenant.customerPath ?? "/estimar/?empresa=" + encodeURIComponent(tenantId));
  ($("#customerLink") as HTMLInputElement).value = link;
  $("#openLink").setAttribute("href", link);
  $("#customerNav").setAttribute("href", link);
  $("#customerNavMobile").setAttribute("href", link);
  $("#estimateCustomerLink").setAttribute("href", link);
  $("#estimateCustomerLink").textContent = link.replace(/^https?:\/\//, "");
  // The privacy policy of this operation: same ?empresa= as the customer link.
  const privacyPath = session.tenant.customerPath
    ? session.tenant.customerPath.replace("/estimar/", "/privacidade/")
    : "/privacidade/?empresa=" + encodeURIComponent(tenantId);
  $("#opPrivacyLink").setAttribute("href", privacyPath);
  document.querySelector("space-estimator")?.setAttribute("privacy-url", privacyPath);
  showBilling(session);
  go(session.user.mustChangePassword ? "account" : "home");
}

// ---------------------------------------------------------------------------
// Subscription: a warning in the last 5 days and, the day after the due date unpaid, the payment screen.
const dateBR = (iso: string) => iso.split("-").reverse().join("/");
const isBlocked = () => document.body.classList.contains("is-blocked");
function showBilling(session: SessionInfo): void {
  const billing = session.tenant.billing;
  const owner = session.tenant.role === "owner";
  document.body.classList.toggle("is-blocked", billing?.blocked === true);
  const bar = $("#billingBar");
  bar.hidden = true;
  if (!billing) return;
  if (billing.blocked) {
    $("#blockedText").textContent = owner
      ? "A mensalidade venceu em " + dateBR(billing.paidUntil!) + " e não foi paga. O painel e o link de atendimento dos clientes ficam bloqueados até o pagamento."
      : "A mensalidade da empresa venceu e o painel está bloqueado. Avise o dono da empresa para regularizar o pagamento.";
    const rows: string[] = [];
    if (owner && billing.plan) rows.push("<dt>Plano</dt><dd>" + esc(billing.planName ?? billing.plan) + (typeof billing.planPrice === "number" ? " · " + brl(billing.planPrice) : "") + "</dd>");
    if (billing.paidUntil) rows.push("<dt>Vencimento</dt><dd>" + dateBR(billing.paidUntil) + "</dd>");
    $("#blockedPlan").innerHTML = rows.join("");
    const pay = $("#blockedPay") as HTMLAnchorElement;
    pay.hidden = !(owner && billing.paymentUrl);
    if (billing.paymentUrl) pay.href = billing.paymentUrl;
    ($("#blockedMsg") as HTMLElement).hidden = true;
    return;
  }
  if (!owner || billing.daysLeft === null || billing.daysLeft > 5) return;
  $("#billingBarText").textContent = billing.daysLeft === 0
    ? "Sua mensalidade vence hoje. Sem o pagamento, o acesso é bloqueado amanhã."
    : "Sua mensalidade vence em " + billing.daysLeft + (billing.daysLeft === 1 ? " dia" : " dias") + " (" + dateBR(billing.paidUntil!) + ").";
  const pay = $("#billingBarPay") as HTMLAnchorElement;
  pay.hidden = !billing.paymentUrl;
  if (billing.paymentUrl) pay.href = billing.paymentUrl;
  bar.hidden = false;
}
/** Reads the session again: after a payment is recorded the panel opens; still unpaid, the payment screen stays. */
async function checkBilling(): Promise<boolean> {
  try {
    const session = await api("/v1/auth/session");
    const wasBlocked = isBlocked();
    applySession(session);
    if (!session.tenant.billing?.blocked && wasBlocked) await loadData();
    return !session.tenant.billing?.blocked;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) showLogin(error.message);
    return false;
  }
}
$("#blockedCheck").addEventListener("click", async () => {
  const button = $("#blockedCheck") as HTMLButtonElement;
  button.disabled = true;
  try {
    if (!await checkBilling()) formMessage("#blockedMsg", "Ainda não consta o pagamento. Se você já pagou, a confirmação pode levar até 1 dia útil; envie o comprovante para a Boxly para liberar antes.");
  } finally { button.disabled = false; }
});
function requirePasswordChange(): void {
  document.body.classList.add("must-change");
  go("account");
}
$("#who").addEventListener("click", () => go("account"));
$("#loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const button = form.querySelector("button") as HTMLButtonElement;
  const data = new FormData(form);
  const email = String(data.get("email") ?? "").trim();
  const password = String(data.get("password") ?? "");
  if (!email || !password) { showLogin("Informe e-mail e senha."); return; }
  button.disabled = true;
  button.textContent = "Entrando...";
  try {
    const session = await api("/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
    form.reset();
    applySession(session);
    if (!session.user.mustChangePassword) await loadData();
  } catch (error) {
    showLogin(error instanceof Error ? error.message : "Não foi possível entrar.");
  } finally {
    button.disabled = false;
    button.textContent = "Entrar";
  }
});
$("#logout").addEventListener("click", async () => {
  await fetch(API + "/v1/auth/logout", { method: "POST" }).catch(() => undefined);
  boxes = []; estimates = [];
  showLogin();
});
for (const id of ["#copyLink", "#copyLink2"]) $(id).addEventListener("click", async () => {
  const input = $("#customerLink") as HTMLInputElement;
  try { await navigator.clipboard.writeText(input.value); }
  catch { input.select(); document.execCommand("copy"); }
  $(id).textContent = "Copiado";
  setTimeout(() => { $(id).textContent = "Copiar link"; }, 2000);
});

const PROVIDER_NAMES: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic (Claude)" };
function showConnectionStatus(mode?: string, problem?: string): void {
  const banner = $("#connectionStatus");
  banner.className = "callout " + (mode ? "ready" : "error");
  // Connected: nothing to say at the top (the mode is in the note at the end of the page).
  banner.hidden = Boolean(mode);
  banner.replaceChildren();
  const message = document.createElement("span");
  message.textContent = mode
    ? "API conectada · análise " + (PROVIDER_NAMES[mode] ? "com IA (" + PROVIDER_NAMES[mode] + ")" : "demonstrativa")
    : "Não foi possível conectar à API. " + (problem ?? "Verifique as variáveis de ambiente do serviço e os logs da Vercel. Para ver os nomes esperados, consulte o guia de implantação.");
  banner.append(message);
  if (!mode) {
    const retry = document.createElement("button");
    retry.className = "btn light";
    retry.type = "button";
    retry.textContent = "Tentar novamente";
    retry.style.marginLeft = "10px";
    retry.addEventListener("click", () => void init());
    banner.append(retry);
  }
}
/** Asks /api/readyz why the API is not serving data; it reports the missing setting or failing dependency. */
async function diagnose(error: unknown): Promise<string> {
  try {
    const response = await fetch(API + "/readyz");
    const data = await response.json();
    if (data?.error?.message) return data.error.message + " (" + data.error.code + ")";
  } catch { /* the API itself is unreachable */ }
  return error instanceof Error ? error.message : "Erro desconhecido.";
}
async function loadData(): Promise<void> {
  if (isBlocked()) { go("blocked"); return; }
  $("#connectionStatus").textContent = "Carregando dados da operação...";
  try {
    await loadUnits();
    const list = listUnitParam() ? "?" + listUnitParam() : "";
    const [loadedBoxes, loadedEstimates, meta] = await Promise.all([api("/v1/boxes?unitId=" + encodeURIComponent(workUnit())), api("/v1/estimates" + list), api("/v1/meta")]);
    boxes = loadedBoxes;
    estimates = loadedEstimates;
    renderBoxes(); renderHome();
    showConnectionStatus(meta.providerMode);
    const provider = PROVIDER_NAMES[meta.providerMode];
    $("#modeNote").textContent = provider
      ? "Modo atual: as fotos são analisadas por IA (" + provider + "). O resultado é uma estimativa visual e deve ser revisado com o cliente."
      : "Modo atual: o fluxo aceita fotos, mas o adaptador de visão ainda devolve inventário demonstrativo. Nenhuma foto é enviada para um sistema externo.";
    void loadQuotes();
    void loadTenantInfo();
    void loadMyPlan();
    void openLinkedQuote();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    showConnectionStatus(undefined, await diagnose(error));
    $("#recentRows").innerHTML = '<tr><td colspan="5">A API não respondeu. Tente reconectar após conferir o ambiente.</td></tr>';
  }
}
// ---------------------------------------------------------------------------
// Minha conta: change your own password (required after signing in with a temporary one)
function formMessage(selector: string, text: string, ok = false): void {
  const el = $(selector);
  el.textContent = text;
  el.className = "formmsg" + (ok ? " ok" : "");
  el.hidden = !text;
}
$("#passwordForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const currentPassword = String(data.get("currentPassword") ?? "");
  const newPassword = String(data.get("newPassword") ?? "");
  if (newPassword !== String(data.get("confirmPassword") ?? "")) { formMessage("#passwordMsg", "As duas senhas novas não são iguais."); return; }
  if (newPassword.length < 8 || !/[0-9]/.test(newPassword) || !/[A-Za-zÀ-ÿ]/.test(newPassword)) {
    formMessage("#passwordMsg", "Use pelo menos 8 caracteres, com letras e números."); return;
  }
  const button = form.querySelector("button") as HTMLButtonElement;
  button.disabled = true;
  try {
    const wasForced = document.body.classList.contains("must-change");
    const session = await api("/v1/auth/password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ currentPassword, newPassword }) });
    form.reset();
    if (wasForced) {
      applySession(session);
      await loadData();
    } else {
      formMessage("#passwordMsg", "Senha alterada. Use a nova senha no próximo acesso.", true);
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    formMessage("#passwordMsg", error instanceof Error ? error.message : "Não foi possível alterar a senha.");
  } finally { button.disabled = false; }
});

// ---------------------------------------------------------------------------
// Equipe (owners): the API creates the login and returns a temporary password shown only once.
interface TeamMember { email: string; role: "owner" | "operator"; unitId?: string | null; createdAt?: string; you: boolean; protected: boolean }
/** Unit choices for a team member: the matriz (whole company) or one filial. */
const unitOptions = (selected: string | null | undefined) => '<option value="">Matriz (vê todas)</option>' +
  units.filter((u) => u.kind === "filial").map((u) => '<option value="' + esc(u.id) + '"' + (u.id === selected ? " selected" : "") + '>' + esc(u.name) + '</option>').join("");
const roleName = (role: string) => role === "owner" ? "Dono" : "Operador";
const teamPath = (email: string) => "/v1/team/" + encodeURIComponent(email);

async function loadTeam(): Promise<void> {
  try {
    const team = await api("/v1/team");
    const note = $("#teamNote");
    note.hidden = team.canCreateAccounts;
    note.textContent = team.canCreateAccounts ? "" : "Para criar contas pelo portal, configure SUPABASE_SECRET_KEY no serviço da API na Vercel e faça Redeploy.";
    renderTeam(team.members);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    $("#teamRows").innerHTML = '<tr><td colspan="5">' + esc(error instanceof Error ? error.message : "Não foi possível carregar a equipe.") + '</td></tr>';
  }
}
function renderTeam(members: TeamMember[]): void {
  $("#teamRows").innerHTML = members.map((m) => {
    const actions = m.you ? '<span class="muted">Você</span>'
      : m.protected ? '<span class="muted">Definido na Vercel</span>'
      : '<div class="rowactions">' + (m.role === "operator" && multiUnit() ? '<select data-act="unit" data-email="' + esc(m.email) + '" aria-label="Unidade de ' + esc(m.email) + '">' + unitOptions(m.unitId) + '</select>' : "") +
        '<button class="btn light" data-act="role" data-email="' + esc(m.email) + '" data-role="' + (m.role === "owner" ? "operator" : "owner") + '">' +
        (m.role === "owner" ? "Tornar operador" : "Tornar dono") + '</button><button class="btn light" data-act="reset" data-email="' + esc(m.email) +
        '">Nova senha</button><button class="btn danger" data-act="remove" data-email="' + esc(m.email) + '">Remover</button></div>';
    return '<tr><td><strong>' + esc(m.email) + '</strong></td><td><span class="badge ' + (m.role === "owner" ? "" : "off") + '">' + roleName(m.role) +
      '</span></td><td>' + (m.role === "owner" ? "Todas" : m.unitId ? esc(unitName(m.unitId)) : "Matriz (todas)") + '</td><td>' +
      (m.createdAt ? new Date(m.createdAt).toLocaleDateString("pt-BR") : "—") + '</td><td>' + actions + '</td></tr>';
  }).join("") || '<tr><td colspan="5" class="muted">Ninguém na equipe ainda.</td></tr>';
  document.querySelectorAll<HTMLButtonElement>("#teamRows button[data-act]").forEach((button) => button.addEventListener("click", () => void teamAction(button)));
  document.querySelectorAll<HTMLSelectElement>("#teamRows select[data-act=unit]").forEach((select) => select.addEventListener("change", async () => {
    select.disabled = true;
    try {
      await api(teamPath(select.dataset.email!), { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ unitId: select.value || MAIN_UNIT }) });
      await loadTeam();
    } catch (error) { handleFailure(error, "Não foi possível mudar a unidade."); select.disabled = false; }
  }));
}
function showCredentials(title: string, hint: string, message: string, email: string): void {
  $("#teamResultTitle").textContent = title;
  $("#teamResultHint").textContent = hint;
  ($("#teamMessage") as HTMLTextAreaElement).value = message;
  $("#whatsTeamMessage").setAttribute("href", "https://wa.me/?text=" + encodeURIComponent(message));
  $("#mailTeamMessage").setAttribute("href", "mailto:" + encodeURIComponent(email) + "?subject=" + encodeURIComponent("Seu acesso ao Boxly") + "&body=" + encodeURIComponent(message));
  $("#teamResult").hidden = false;
  $("#teamResult").scrollIntoView({ behavior: "smooth", block: "center" });
}
function accessMessage(email: string, password?: string): string {
  const operation = current?.tenant.name ? " (" + current.tenant.name + ")" : "";
  const lines = ["Olá! Seu acesso à área da equipe do Boxly" + operation + " está pronto.", "", "Endereço: " + location.origin + "/equipe/", "E-mail: " + email];
  if (password) lines.push("Senha temporária: " + password, "", "No primeiro acesso, você vai criar uma senha só sua.");
  else lines.push("", "Entre com a senha que você já usa no Boxly.");
  return lines.join("\n");
}
$("#teamForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const email = String(data.get("email") ?? "").trim().toLowerCase();
  const role = String(data.get("role") ?? "operator");
  const unitId = role === "owner" ? "" : String(data.get("unitId") ?? "");
  const button = form.querySelector("button") as HTMLButtonElement;
  formMessage("#teamError", "");
  button.disabled = true;
  try {
    const result = await api("/v1/team", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, role, ...(unitId ? { unitId } : {}) }) });
    form.reset();
    if (result.temporaryPassword) {
      showCredentials("Acesso criado para " + email, "Envie a mensagem abaixo para a pessoa. A senha temporária aparece só agora: copie antes de fechar.", accessMessage(email, result.temporaryPassword), email);
    } else {
      showCredentials(email + " foi incluído na equipe", "Este e-mail já tinha uma conta de login, então a senha continua a mesma. Avise a pessoa:", accessMessage(email), email);
    }
    await loadTeam();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    formMessage("#teamError", error instanceof Error ? error.message : "Não foi possível adicionar.");
  } finally { button.disabled = false; }
});
async function teamAction(button: HTMLButtonElement): Promise<void> {
  const email = button.dataset.email!;
  const act = button.dataset.act;
  if (act === "remove" && !confirm("Remover o acesso de " + email + " a esta operação? A pessoa sai na hora.")) return;
  if (act === "reset" && !confirm("Gerar uma nova senha temporária para " + email + "? A senha atual dessa pessoa deixa de funcionar.")) return;
  button.disabled = true;
  try {
    if (act === "role") {
      await api(teamPath(email), { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: button.dataset.role }) });
    } else if (act === "remove") {
      await api(teamPath(email), { method: "DELETE" });
    } else if (act === "reset") {
      const result = await api(teamPath(email) + "/reset-password", { method: "POST" });
      showCredentials("Nova senha para " + email, "Envie a mensagem abaixo para a pessoa. A senha temporária aparece só agora: copie antes de fechar.", accessMessage(email, result.temporaryPassword), email);
    }
    await loadTeam();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    alert(error instanceof Error ? error.message : "Não foi possível concluir.");
    button.disabled = false;
  }
}
$("#copyTeamMessage").addEventListener("click", async () => {
  const area = $("#teamMessage") as HTMLTextAreaElement;
  try { await navigator.clipboard.writeText(area.value); }
  catch { area.select(); document.execCommand("copy"); }
  $("#copyTeamMessage").textContent = "Copiada";
  setTimeout(() => { $("#copyTeamMessage").textContent = "Copiar mensagem"; }, 2000);
});
$("#closeTeamResult").addEventListener("click", () => {
  $("#teamResult").hidden = true;
  ($("#teamMessage") as HTMLTextAreaElement).value = "";
});

// ---------------------------------------------------------------------------
// Cotações: requests customers make after the estimate. The team answers on WhatsApp and records the status.
const QUOTE_STATUS: Record<string, string> = { nova: "Nova", em_atendimento: "Em atendimento", cotacao_enviada: "Cotação enviada", fechada: "Fechada", perdida: "Perdida" };
const statusBadge = (status: string) => '<span class="badge ' + (({ nova: "new", fechada: "done", perdida: "off" } as Record<string, string>)[status] ?? "") + '">' + esc(QUOTE_STATUS[status] ?? status) + '</span>';
const dateTime = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** Brazilian numbers as (11) 98765-4321; others with + and the country code. */
function phone(digits: string): string {
  const match = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(digits);
  return match ? "(" + match[1] + ") " + match[2] + "-" + match[3] : "+" + digits;
}
let quotes: any[] = [];
let tenantInfo: {
  name: string; whatsapp: string | null; legalName: string | null; cnpj: string | null; privacyEmail: string | null; notifyEmails?: string[];
  brand?: Brand;
} | undefined;

function showNewQuotes(count: number): void {
  document.querySelectorAll<HTMLElement>(".navcount").forEach((el) => { el.hidden = count === 0; el.textContent = String(count); });
  $("#newQuoteCount").textContent = String(count);
}
async function loadQuotes(): Promise<void> {
  if (!tenantId) return;
  const params = new URLSearchParams();
  const status = ($("#quoteStatus") as HTMLSelectElement).value;
  const search = ($("#quoteSearch") as HTMLInputElement).value.trim();
  if (status) params.set("status", status);
  if (search) params.set("q", search);
  if (listUnitParam()) params.set("unitId", pickedUnit);
  try {
    const data = await api("/v1/quotes" + (params.toString() ? "?" + params : ""));
    quotes = data.quotes;
    showNewQuotes(data.newCount);
    renderQuotes(Boolean(status || search || listUnitParam()));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    $("#quoteRows").innerHTML = '<tr><td colspan="7">' + esc(error instanceof Error ? error.message : "Não foi possível carregar as cotações.") + '</td></tr>';
  }
}
function renderQuotes(filtered: boolean): void {
  $("#quoteRows").innerHTML = quotes.map((q) => '<tr><td><strong>' + esc(q.code) + '</strong>' + unitSmall(q.unitId) + '</td><td>' + esc(q.name) + '<small>' + esc(phone(q.whatsapp)) +
    '</small></td><td>' + esc(dateTime(q.createdAt)) + '</td><td>' + formatNumber(q.estimatedFloorAreaM2) + ' m² · ' + formatNumber(q.totalVolumeM3) + ' m³</td><td>' +
    esc(q.boxLabel ?? "Atendimento") + '</td><td>' + statusBadge(q.status) + '</td><td><button class="btn light" data-quote="' + esc(q.id) + '">Abrir</button></td></tr>').join("") ||
    '<tr><td colspan="7" class="muted">' + (filtered ? "Nenhuma cotação encontrada com esse filtro." : "Nenhum pedido ainda. Eles aparecem aqui quando o cliente pede a cotação depois de confirmar a estimativa.") + '</td></tr>';
  document.querySelectorAll<HTMLButtonElement>("#quoteRows [data-quote]").forEach((button) => button.addEventListener("click", () => void openQuote(button.dataset.quote!)));
}
let searchTimer: ReturnType<typeof setTimeout> | undefined;
$("#quoteSearch").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => void loadQuotes(), 300); });
$("#quoteStatus").addEventListener("change", () => void loadQuotes());
// New requests show up in the menu while the panel stays open.
setInterval(() => { if (tenantId && current && !document.body.classList.contains("must-change") && document.visibilityState === "visible") void loadQuotes(); }, 60_000);

/** /equipe/?cotacao=BX-XXXX (link of the e-mail notice): opens that quote once signed in. */
async function openLinkedQuote(): Promise<void> {
  const code = new URLSearchParams(location.search).get("cotacao")?.trim().toUpperCase();
  if (!code) return;
  history.replaceState(null, "", location.pathname);
  go("quotes");
  try {
    const data = await api("/v1/quotes?q=" + encodeURIComponent(code));
    const found = data.quotes.find((q: any) => q.code === code);
    if (found) await openQuote(found.id);
    else formMessage("#quotesMsg", "A cotação " + code + " não foi encontrada nesta operação.");
  } catch (error) { handleFailure(error, "Não foi possível abrir a cotação."); }
}
async function openQuote(id: string): Promise<void> {
  formMessage("#quotesMsg", "");
  const detail = $("#quoteDetail");
  detail.hidden = false;
  detail.innerHTML = '<p class="muted">Carregando cotação...</p>';
  detail.scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    renderQuoteDetail(await api("/v1/quotes/" + encodeURIComponent(id)));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    detail.innerHTML = '<p class="formmsg">' + esc(error instanceof Error ? error.message : "Não foi possível abrir a cotação.") + '</p>';
  }
}
/** Where the items fit in each unit (a network): the box, free count and price; the matriz can hand the quote over. */
function networkBlock(quote: any, rows: any[]): string {
  if (!rows.length) return "";
  const line = (r: any) => {
    const facts = r.box ? [formatNumber(boxFloorAreaM2(r.box), 1) + " m²", r.freeCount === null ? "sem controle de quantidade" : r.freeCount + (r.freeCount === 1 ? " livre" : " livres"),
      typeof r.monthlyPrice === "number" ? brl(r.monthlyPrice) : ""].filter(Boolean).join(" · ") : "";
    return '<tr' + (r.current ? ' class="netcurrent"' : "") + '><td><strong>' + esc(r.unit.name) + '</strong>' + (r.current ? ' <span class="badge">desta cotação</span>' : r.smaller ? ' <span class="badge new">box menor livre</span>' : "") +
      (r.unit.address ? "<small>" + esc(r.unit.address) + "</small>" : "") + '</td><td>' + (r.box ? esc(r.box.label) + "<small>" + facts + "</small>" : '<span class="muted">Nenhum box livre comporta</span>') + '</td></tr>';
  };
  const others = rows.filter((r) => !r.current);
  const move = myUnitId ? "" : '<div class="linkrow netmove"><select id="quoteMoveUnit" aria-label="Unidade de destino">' + others.map((r) => '<option value="' + esc(r.unit.id) + '">' + esc(r.unit.name) + '</option>').join("") +
    '</select><button class="btn light" type="button" id="quoteMove">Passar a cotação para esta unidade</button></div><p class="muted" style="margin:4px 0 0">A estimativa é recalculada com o catálogo da unidade escolhida, e a equipe dela passa a ver a cotação.</p>';
  return '<h3 style="margin-top:18px">Disponibilidade na rede</h3><div class="tablewrap"><table class="nettable"><thead><tr><th>Unidade</th><th>Box que comporta</th></tr></thead><tbody>' +
    rows.map(line).join("") + '</tbody></table></div>' + (others.length ? move : "");
}
function renderQuoteDetail(data: { quote: any; estimate: any; photoIds: string[]; photoCount: number; network?: any[] }): void {
  const { quote, estimate } = data;
  const firstName = String(quote.name).split(" ")[0];
  const reply = "Olá, " + firstName + "! Aqui é da " + (current?.tenant.name ?? "equipe") + ", sobre a sua cotação " + quote.code + ".";
  const photoUrl = (assetId: string) => API + "/v1/quotes/" + encodeURIComponent(quote.id) + "/photos/" + encodeURIComponent(assetId) + "?tenantId=" + encodeURIComponent(tenantId);
  const photos = data.photoIds.length
    ? '<div class="photos">' + data.photoIds.map((assetId, i) => '<a href="' + esc(photoUrl(assetId)) + '" target="_blank" rel="noopener" title="Abrir foto ' + (i + 1) + '"><img src="' + esc(photoUrl(assetId)) + '" alt="Foto ' + (i + 1) + ' enviada pelo cliente" loading="lazy"></a>').join("") + '</div><p class="muted">Guardadas por 30 dias a partir do pedido.</p>'
    : '<p class="muted">' + (data.photoCount ? "As fotos já foram excluídas pelo prazo de guarda." : "Nenhuma foto registrada para esta estimativa.") + '</p>';
  const items = itemRows(estimate?.items ?? []);
  const box = estimate?.recommendation?.box;
  $("#quoteDetail").innerHTML =
    '<div class="qhead"><div><div class="muted">Pedido em ' + esc(dateTime(quote.createdAt)) + '</div><div class="qcode">' + esc(quote.code) + '</div></div><div class="linkrow">' +
    '<a class="btn" style="text-decoration:none" target="_blank" rel="noopener" href="' + esc("https://wa.me/" + quote.whatsapp + "?text=" + encodeURIComponent(reply)) + '">Responder no WhatsApp</a>' +
    (quote.email ? '<a class="btn light" style="text-decoration:none" href="' + esc("mailto:" + quote.email + "?subject=" + encodeURIComponent("Cotação " + quote.code)) + '">E-mail</a>' : "") +
    '<button class="btn light" type="button" id="quoteEstimate">Ver estimativa</button><button class="btn danger owner-only" type="button" id="deleteQuote">Excluir</button><button class="btn light" type="button" id="closeQuote">Fechar</button></div></div>' +
    '<div class="qgrid"><div><h3>Cliente</h3><dl class="kv">' + (multiUnit() ? '<dt>Unidade</dt><dd>' + esc(unitName(quote.unitId)) + '</dd>' : "") +
    (quote.originUnitId && quote.originUnitId !== quote.unitId ? '<dt>Pedido pelo link</dt><dd>' + esc(unitName(quote.originUnitId)) + '</dd>' : "") + '<dt>Nome</dt><dd>' + esc(quote.name) + '</dd><dt>WhatsApp</dt><dd>' + esc(phone(quote.whatsapp)) + '</dd><dt>E-mail</dt><dd>' + esc(quote.email ?? "—") + '</dd></dl>' +
    '<h3 style="margin-top:18px">Estimativa</h3><dl class="kv"><dt>Box indicado</dt><dd>' + esc(box?.label ?? "Nenhum box comporta: atendimento") + '</dd><dt>Área dos itens</dt><dd>' +
    formatNumber(estimate?.estimatedFloorAreaM2 ?? 0) + ' m²</dd><dt>Volume</dt><dd>' + formatNumber(estimate?.totalVolumeM3 ?? 0) + ' m³</dd>' + boxPriceRow(box) + '</dl>' +
    // Notes the customer saw with the result, such as how to store the items to fit this box.
    (estimate?.warnings ?? []).map((warning: string) => '<p class="muted qnote">' + esc(warning) + '</p>').join("") +
    networkBlock(quote, data.network ?? []) +
    '<form class="qform" id="quoteForm"><label class="muted" for="qStatus">Situação</label><select id="qStatus">' +
    Object.entries(QUOTE_STATUS).map(([value, label]) => '<option value="' + value + '"' + (value === quote.status ? " selected" : "") + '>' + label + '</option>').join("") +
    '</select><label class="muted" for="qNotes">Observações da equipe</label><textarea id="qNotes" maxlength="2000" placeholder="Preço passado, data combinada, motivo da perda..."></textarea>' +
    '<div><button class="btn" type="submit">Salvar</button></div><p class="formmsg" id="quoteMsg" role="status" hidden></p></form></div>' +
    '<div><h3>Fotos</h3>' + photos + '<div id="quoteItems" style="margin-top:18px">' + itemsBlock(ITEMS_TITLE, items) + '</div></div></div>';
  ($("#qNotes") as HTMLTextAreaElement).value = quote.notes ?? "";
  $("#closeQuote").addEventListener("click", () => { $("#quoteDetail").hidden = true; $("#quoteDetail").replaceChildren(); });
  $("#quoteEstimate").addEventListener("click", () => void openEstimate(quote.estimateId, true));
  document.getElementById("quoteMove")?.addEventListener("click", async (event) => {
    const select = $("#quoteMoveUnit") as HTMLSelectElement;
    const target = select.value;
    if (!target || !confirm("Passar a cotação " + quote.code + " para a unidade " + unitName(target) + "? O box indicado é recalculado com o catálogo dela.")) return;
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      await api("/v1/quotes/" + encodeURIComponent(quote.id), { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ unitId: target }) });
      await openQuote(quote.id);
      formMessage("#quoteMsg", "Cotação passada para a unidade " + unitName(target) + ".", true);
      await Promise.all([loadQuotes(), refreshEstimates()]);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
      button.disabled = false;
      formMessage("#quoteMsg", error instanceof Error ? error.message : "Não foi possível mudar a unidade.");
    }
  });
  if (estimate) wireItemEditing($("#quoteItems"), quote.estimateId, estimate.items ?? [], () => openQuote(quote.id), ITEMS_TITLE);
  // Owners: removes the customer's contact data; the photos go back to the 24-hour rule and the estimate stays in the history.
  $("#deleteQuote").addEventListener("click", async (event) => {
    if (!confirm("Excluir a cotação " + quote.code + "? O nome, o WhatsApp e o e-mail do cliente são apagados, e as fotos são excluídas (ou ficam só até completar 24 horas do envio). A estimativa continua no histórico. Não dá para desfazer.")) return;
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      await api("/v1/quotes/" + encodeURIComponent(quote.id), { method: "DELETE" });
      $("#quoteDetail").hidden = true;
      $("#quoteDetail").replaceChildren();
      formMessage("#quotesMsg", "Cotação " + quote.code + " excluída.", true);
      await Promise.all([loadQuotes(), refreshEstimates()]);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
      button.disabled = false;
      formMessage("#quoteMsg", error instanceof Error ? error.message : "Não foi possível excluir.");
    }
  });
  $("#quoteForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = (event.currentTarget as HTMLFormElement).querySelector("button") as HTMLButtonElement;
    button.disabled = true;
    try {
      const status = ($("#qStatus") as HTMLSelectElement).value;
      const closing = status === "fechada" && quote.status !== "fechada";
      await api("/v1/quotes/" + encodeURIComponent(quote.id), {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ status, notes: ($("#qNotes") as HTMLTextAreaElement).value }),
      });
      quote.status = status;
      let message = "Salvo.";
      // Closed deal: offer to take one box of that size out of the free count of the quote's unit.
      if (closing && box && confirm("Negócio fechado. Dar baixa de 1 box \"" + box.label + "\" livre" + (multiUnit() ? " na unidade " + unitName(quote.unitId) : "") + "?")) {
        try {
          const stock = await api("/v1/boxes/stock", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ unitId: quote.unitId, boxId: box.id, delta: -1 }) });
          message = stock.tracked ? "Salvo. " + box.label + ": " + stock.freeCount + (stock.freeCount === 1 ? " livre agora." : " livres agora.") : "Salvo. Este tamanho está sem controle de quantidade no catálogo.";
          if (quote.unitId === workUnit()) boxes = boxes.map((b) => b.id === box.id ? { ...b, freeCount: stock.freeCount } : b);
        } catch (error) {
          message = "Salvo, mas não deu para dar baixa no box: " + (error instanceof Error ? error.message : "erro desconhecido.");
        }
      }
      formMessage("#quoteMsg", message, true);
      await Promise.all([loadQuotes(), refreshEstimates()]);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
      formMessage("#quoteMsg", error instanceof Error ? error.message : "Não foi possível salvar.");
    } finally { button.disabled = false; }
  });
}

// ---------------------------------------------------------------------------
// Item editing by the team (quote and estimate details): the same review route the customer uses, so the box,
// the area and the notes are recalculated with the catalog of the estimate's unit.
const ITEMS_TITLE = "Itens confirmados";
const itemRows = (items: any[]) => items.map((item: any) => '<tr><td>' + esc(categoryLabel(item.category)) + '</td><td>' + item.quantity + '</td><td>' +
  [item.dimensionsM.height, item.dimensionsM.length, item.dimensionsM.width].map(meters).join(" × ") + ' m</td><td>' + storageLabel(item) + '</td><td>' +
  formatNumber(itemVolumeM3(item)) + ' m³</td></tr>').join("");
function itemsBlock(title: string, rows: string): string {
  return '<div class="itemshead"><h3>' + esc(title) + '</h3><button class="btn light small" type="button" data-edit-items>Editar itens</button></div>' +
    '<div class="tablewrap"><table class="qitems"><thead><tr><th>Item</th><th>Qtd.</th><th>A × L × P</th><th>Guardar</th><th>Volume</th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="5" class="muted">Sem itens.</td></tr>') + '</tbody></table></div>';
}
interface EditRow { base: any; name: HTMLInputElement; quantity: HTMLInputElement; height: HTMLInputElement; length: HTMLInputElement; width: HTMLInputElement; storage: HTMLSelectElement; volume: HTMLElement }
function wireItemEditing(box: HTMLElement, estimateId: string, items: any[], reopen: () => Promise<void>, title: string): void {
  box.querySelector<HTMLButtonElement>("[data-edit-items]")?.addEventListener("click", () => editItems(box, estimateId, items, reopen, title));
}
function editItems(box: HTMLElement, estimateId: string, items: any[], reopen: () => Promise<void>, title: string): void {
  box.replaceChildren();
  // While editing, the items column takes most of the width.
  box.closest(".qgrid")?.classList.add("editing");
  const head = document.createElement("div");
  head.className = "itemshead";
  const h3 = document.createElement("h3");
  h3.textContent = "Editar " + title.toLowerCase();
  head.append(h3);
  const wrap = document.createElement("div");
  wrap.className = "tablewrap";
  const table = document.createElement("table");
  table.className = "qitems qedit";
  table.innerHTML = '<thead><tr><th>Item</th><th>Qtd.</th><th title="Altura">A (m)</th><th title="Largura">L (m)</th><th title="Profundidade">P (m)</th><th title="Em pé: apoiado na lateral, para caber num box menor">Guardar</th><th>Volume</th><th aria-label="Remover"></th></tr></thead>';
  const body = document.createElement("tbody");
  table.append(body);
  wrap.append(table);
  const rows: EditRow[] = [];
  const totals = document.createElement("p");
  totals.className = "muted qnote";
  totals.setAttribute("role", "status");
  const message = document.createElement("p");
  message.className = "formmsg";
  message.setAttribute("role", "alert");
  message.hidden = true;
  const number = (field: HTMLInputElement) => Number(field.value.replace(",", "."));
  const edited = () => rows.map((row) => {
    const name = row.name.value.trim().replace(/\s+/g, " ");
    return {
      ...row.base,
      // An unchanged name keeps the original category (and its translation); a new one is stored as typed.
      category: name === categoryLabel(row.base.category) ? row.base.category : name,
      quantity: number(row.quantity) || 0, ...storageFlags(row.storage.value as StorageMode),
      dimensionsM: { length: number(row.length) || 0, width: number(row.width) || 0, height: number(row.height) || 0 },
    };
  });
  const refresh = () => {
    const list = edited();
    list.forEach((item, i) => { rows[i]!.volume.textContent = formatNumber(itemVolumeM3(item)) + " m³"; });
    const space = estimateSpace(list);
    totals.textContent = "Total: " + formatNumber(space.totalVolumeM3) + " m³ · área de piso estimada " + formatNumber(space.estimatedFloorAreaM2) + " m² (box de 2,5 m de altura). O box é escolhido ao salvar.";
  };
  const addRow = (item: any | null) => {
    const base = item ?? { category: "", quantity: 1, dimensionsM: { length: 0, width: 0, height: 0 }, confidence: 1, stackable: false, evidence: "adicionado pela equipe" };
    const tr = document.createElement("tr");
    const input = (value: string, label: string, kind: "text" | "number") => {
      const field = document.createElement("input");
      field.type = kind === "text" ? "text" : "number";
      if (kind === "number") { field.inputMode = "decimal"; field.step = "0.01"; field.min = "0"; }
      field.value = value;
      field.setAttribute("aria-label", label);
      return field;
    };
    const name = input(item ? categoryLabel(base.category) : "", "Nome do item", "text");
    name.maxLength = 80; name.placeholder = "Nome do item"; name.setAttribute("list", "teamTypicalItems");
    const quantity = input(String(base.quantity), "Quantidade", "number");
    quantity.step = "1"; quantity.inputMode = "numeric";
    const height = input(base.dimensionsM.height ? String(base.dimensionsM.height) : "", "Altura em metros", "number");
    const length = input(base.dimensionsM.length ? String(base.dimensionsM.length) : "", "Largura em metros", "number");
    const width = input(base.dimensionsM.width ? String(base.dimensionsM.width) : "", "Profundidade em metros", "number");
    const storage = document.createElement("select");
    for (const option of STORAGE_MODES) storage.add(new Option(option.label, option.value));
    storage.value = storageMode(base);
    storage.setAttribute("aria-label", "Como guardar");
    const volume = document.createElement("span");
    const remove = document.createElement("button");
    remove.type = "button"; remove.className = "btn light small"; remove.textContent = "×"; remove.title = "Remover item";
    remove.setAttribute("aria-label", "Remover item");
    const row: EditRow = { base, name, quantity, height, length, width, storage, volume };
    if (!item) {
      // A suggested name fills its typical measures while they are empty.
      name.addEventListener("input", () => {
        const typical = findTypicalItem(name.value);
        if (!typical || height.value || length.value || width.value) return;
        height.value = String(typical.height); length.value = String(typical.length); width.value = String(typical.width);
        storage.value = storageMode(typical);
        refresh();
      });
    }
    remove.addEventListener("click", () => { rows.splice(rows.indexOf(row), 1); tr.remove(); refresh(); });
    for (const field of [quantity, height, length, width]) field.addEventListener("input", refresh);
    storage.addEventListener("change", refresh);
    const labels = ["Item", "Qtd.", "A (m)", "L (m)", "P (m)", "Guardar", "Volume", ""];
    [name, quantity, height, length, width, storage, volume, remove].forEach((element, i) => {
      const td = document.createElement("td");
      td.dataset.label = labels[i];
      td.append(element);
      tr.append(td);
    });
    body.append(tr);
    rows.push(row);
    return row;
  };
  for (const item of items) addRow(item);
  if (!items.length) addRow(null);
  const datalist = document.createElement("datalist");
  datalist.id = "teamTypicalItems";
  for (const typical of TYPICAL_ITEMS) datalist.append(new Option(typical.name));
  const actions = document.createElement("div");
  actions.className = "linkrow";
  actions.style.marginTop = "10px";
  const add = document.createElement("button");
  add.type = "button"; add.className = "btn light"; add.textContent = "+ Adicionar item";
  add.addEventListener("click", () => { addRow(null).name.focus(); refresh(); });
  const save = document.createElement("button");
  save.type = "button"; save.className = "btn"; save.textContent = "Salvar e recalcular o box";
  const cancel = document.createElement("button");
  cancel.type = "button"; cancel.className = "btn light"; cancel.textContent = "Cancelar";
  cancel.addEventListener("click", () => {
    box.closest(".qgrid")?.classList.remove("editing");
    box.innerHTML = itemsBlock(title, itemRows(items));
    wireItemEditing(box, estimateId, items, reopen, title);
  });
  // Same rules as the API: a name, a whole quantity and measures between 0 and 20 m on every line.
  const validate = (): string | null => {
    if (!rows.length) return "Deixe ao menos um item.";
    if (rows.some((row) => !row.name.value.trim())) return "Dê um nome a cada item ou remova a linha.";
    if (rows.some((row) => { const q = number(row.quantity); return !Number.isInteger(q) || q < 0 || q > 1000; })) return "As quantidades devem ser números inteiros.";
    if (rows.some((row) => [row.height, row.length, row.width].some((field) => { const v = number(field); return !(v > 0 && v <= 20); }))) return "Preencha A, L e P de cada item, em metros (por exemplo 0,8).";
    if (rows.every((row) => number(row.quantity) === 0)) return "Informe a quantidade de ao menos um item.";
    return null;
  };
  save.addEventListener("click", async () => {
    const problem = validate();
    message.hidden = !problem;
    message.textContent = problem ?? "";
    if (problem) return;
    save.disabled = true;
    save.textContent = "Recalculando...";
    try {
      await api("/v1/estimates/" + encodeURIComponent(estimateId) + "/review", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: edited() }),
      });
      await refreshEstimates();
      await reopen();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
      save.disabled = false;
      save.textContent = "Salvar e recalcular o box";
      message.hidden = false;
      message.textContent = error instanceof Error ? error.message : "Não foi possível salvar os itens.";
    }
  });
  actions.append(add, save, cancel);
  box.append(head, wrap, datalist, totals, message, actions);
  refresh();
  rows[0]?.name.focus();
}

// ---------------------------------------------------------------------------
// Operação (owners): the name customers see and the WhatsApp that receives quote requests.
async function loadTenantInfo(): Promise<void> {
  try {
    tenantInfo = await api("/v1/tenant");
    showWhatsappNote();
    showSideLogo();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) showLogin(error.message);
  }
}
function showWhatsappNote(): void {
  const note = $("#quoteWhatsNote");
  note.hidden = !tenantInfo || Boolean(tenantInfo.whatsapp);
  note.replaceChildren();
  if (note.hidden) return;
  const text = document.createElement("span");
  text.textContent = "O WhatsApp da operação não está cadastrado: o cliente recebe só o código, e a equipe chama pelo número que ele informou. ";
  note.append(text);
  if (document.body.classList.contains("is-owner")) {
    const open = document.createElement("button");
    open.type = "button"; open.className = "btn light"; open.textContent = "Cadastrar WhatsApp";
    open.addEventListener("click", () => go("operation"));
    note.append(open);
  } else {
    note.append("Peça a um dono para cadastrar em Operação.");
  }
}
const OPERATION_FIELDS = ["#opName", "#opWhatsapp", "#opLegalName", "#opCnpj", "#opPrivacyEmail", "#opNotify"];
// Fills the form from tenantInfo, but never over a field the owner has already started editing:
// the refresh below can arrive after they began typing.
function fillOperation(): void {
  if (!tenantInfo) return;
  const values: Array<[string, string]> = [
    ["#opName", tenantInfo.name],
    ["#opWhatsapp", tenantInfo.whatsapp ? phone(tenantInfo.whatsapp) : ""],
    ["#opLegalName", tenantInfo.legalName ?? ""],
    ["#opCnpj", tenantInfo.cnpj ?? ""],
    ["#opPrivacyEmail", tenantInfo.privacyEmail ?? ""],
    ["#opNotify", (tenantInfo.notifyEmails ?? []).join(", ")],
  ];
  for (const [selector, value] of values) {
    const input = $(selector) as HTMLInputElement;
    if (input.dataset.edited !== "1") input.value = value;
  }
}
function clearOperationEdits(): void {
  for (const selector of OPERATION_FIELDS) delete ($(selector) as HTMLInputElement).dataset.edited;
}
async function loadOperation(): Promise<void> {
  formMessage("#operationMsg", "");
  formMessage("#brandMsg", "");
  clearOperationEdits();
  fillOperation();
  fillBrand();
  void loadMyPlan();
  await loadTenantInfo();
  fillOperation();
  fillBrand();
}
$("#operationForm").addEventListener("input", (event) => {
  (event.target as HTMLInputElement).dataset.edited = "1";
});
$("#operationForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = (event.currentTarget as HTMLFormElement).querySelector("button") as HTMLButtonElement;
  button.disabled = true;
  try {
    tenantInfo = await api("/v1/tenant", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: ($("#opName") as HTMLInputElement).value, whatsapp: ($("#opWhatsapp") as HTMLInputElement).value,
        legalName: ($("#opLegalName") as HTMLInputElement).value, cnpj: ($("#opCnpj") as HTMLInputElement).value,
        privacyEmail: ($("#opPrivacyEmail") as HTMLInputElement).value,
        notifyEmails: ($("#opNotify") as HTMLInputElement).value,
      }),
    });
    clearOperationEdits();
    fillOperation();
    $("#tenantName").textContent = tenantInfo!.name;
    $("#homeTitle").textContent = tenantInfo!.name;
    if (current) current.tenant.name = tenantInfo!.name;
    showWhatsappNote();
    formMessage("#operationMsg", "Dados salvos. O cliente já vê o novo nome" + (tenantInfo!.whatsapp ? " e o botão do WhatsApp." : "."), true);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    formMessage("#operationMsg", error instanceof Error ? error.message : "Não foi possível salvar.");
  } finally { button.disabled = false; }
});

// ---------------------------------------------------------------------------
// Aparência (owners): logo, main color and welcome line of the customer page; the logo also tops the panel menu.
const DEFAULT_COLOR = "#185c46";
function showSideLogo(): void {
  const url = tenantInfo?.brand?.logoUrl;
  $("#sideLogo").hidden = !url;
  $("#sideBrand").hidden = Boolean(url);
  if (url) ($("#sideLogoImg") as HTMLImageElement).src = url;
  ($("#sideLogoImg") as HTMLImageElement).alt = tenantInfo?.name ?? "";
}
function showLogoPreview(): void {
  const url = tenantInfo?.brand?.logoUrl;
  const box = $("#logoPreview");
  box.replaceChildren();
  if (url) { const img = document.createElement("img"); img.src = url; img.alt = "Logo atual"; box.append(img); }
  else { const none = document.createElement("span"); none.className = "muted"; none.textContent = "Sem logo"; box.append(none); }
  $("#logoRemove").hidden = !url;
  updateBrandPreview();
}
function fillBrand(): void {
  const brand = tenantInfo?.brand;
  ($("#brandColor") as HTMLInputElement).value = brand?.color ?? DEFAULT_COLOR;
  ($("#brandColorText") as HTMLInputElement).value = brand?.color ?? "";
  ($("#brandWelcome") as HTMLInputElement).value = brand?.welcome ?? "";
  $("#brandView").setAttribute("href", ($("#customerLink") as HTMLInputElement).value || "/estimar/");
  showLogoPreview();
}
function chosenColor(): string | null {
  const text = ($("#brandColorText") as HTMLInputElement).value.trim().toLowerCase();
  return text ? (text.startsWith("#") ? text : "#" + text) : null;
}
function updateBrandPreview(): void {
  const color = chosenColor();
  applyBrand($("#brandPreview"), color && /^#[0-9a-f]{6}$/.test(color) ? color : DEFAULT_COLOR);
  const name = tenantInfo?.name ?? current?.tenant.name ?? "Sua empresa";
  $("#pvName").textContent = name;
  const mark = $("#pvLogo");
  mark.replaceChildren();
  mark.classList.toggle("hasimg", Boolean(tenantInfo?.brand?.logoUrl));
  const url = tenantInfo?.brand?.logoUrl;
  if (url) { const img = document.createElement("img"); img.src = url; img.alt = ""; mark.append(img); }
  else mark.textContent = name.charAt(0).toUpperCase();
}
$("#brandColor").addEventListener("input", () => {
  ($("#brandColorText") as HTMLInputElement).value = ($("#brandColor") as HTMLInputElement).value;
  updateBrandPreview();
});
$("#brandColorText").addEventListener("input", () => {
  const color = chosenColor();
  if (color && /^#[0-9a-f]{6}$/.test(color)) ($("#brandColor") as HTMLInputElement).value = color;
  updateBrandPreview();
});
$("#brandColorReset").addEventListener("click", () => {
  ($("#brandColorText") as HTMLInputElement).value = "";
  ($("#brandColor") as HTMLInputElement).value = DEFAULT_COLOR;
  updateBrandPreview();
});
$("#brandForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = (event.currentTarget as HTMLFormElement).querySelector("button[type=submit]") as HTMLButtonElement;
  const color = chosenColor();
  if (color && !/^#[0-9a-f]{6}$/.test(color)) { formMessage("#brandMsg", "Use uma cor no formato #185c46, ou escolha no quadrado colorido."); return; }
  button.disabled = true;
  try {
    tenantInfo = await api("/v1/tenant/brand", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ color, welcome: ($("#brandWelcome") as HTMLInputElement).value }),
    });
    fillBrand();
    formMessage("#brandMsg", "Aparência salva. A página do cliente e o código do site já usam a nova aparência.", true);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    formMessage("#brandMsg", error instanceof Error ? error.message : "Não foi possível salvar.");
  } finally { button.disabled = false; }
});
/** Any picture works: the browser scales it down to at most 480 px and sends a PNG (keeps transparency). */
async function shrinkLogo(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 480 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Não foi possível ler a imagem.")), "image/png"));
}
$("#logoFile").addEventListener("change", async (event) => {
  const input = event.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  formMessage("#brandMsg", "Enviando o logo...", true);
  try {
    const form = new FormData();
    form.append("logo", await shrinkLogo(file), "logo.png");
    tenantInfo = await api("/v1/tenant/logo", { method: "PUT", body: form });
    showLogoPreview();
    showSideLogo();
    formMessage("#brandMsg", "Logo salvo.", true);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    formMessage("#brandMsg", error instanceof Error ? error.message : "Não foi possível enviar o logo. Tente uma imagem PNG ou JPG.");
  }
});
$("#logoRemove").addEventListener("click", async () => {
  if (!confirm("Remover o logo? A página do cliente passa a mostrar a inicial do nome.")) return;
  try {
    tenantInfo = await api("/v1/tenant/logo", { method: "DELETE" });
    showLogoPreview();
    showSideLogo();
    formMessage("#brandMsg", "Logo removido.", true);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    formMessage("#brandMsg", error instanceof Error ? error.message : "Não foi possível remover.");
  }
});

// ---------------------------------------------------------------------------
// Link e site: the customer link, a QR code and one line of code for the company's site (embed.js), per unit.
/** One link for the whole company (a network's customer picks the unit on the page); filial staff share their unit's. */
function sharePath(): string {
  const unit = units.find((u) => u.id === (myUnitId ?? "matriz"));
  return unit?.customerPath ?? current?.tenant.customerPath ?? "/estimar/?empresa=" + encodeURIComponent(tenantId);
}
function embedCode(mode: "botao" | "pagina"): string {
  const params = new URL(sharePath(), location.origin).searchParams;
  const attrs = ['src="' + location.origin + '/embed.js"', 'data-empresa="' + esc(params.get("empresa") ?? tenantId) + '"'];
  if (params.get("unidade")) attrs.push('data-unidade="' + esc(params.get("unidade")!) + '"');
  if (mode === "pagina") attrs.push('data-modo="pagina"');
  return "<script " + attrs.join(" ") + " async></script>";
}
function renderShare(): void {
  const link = location.origin + sharePath();
  ($("#shareLink") as HTMLInputElement).value = link;
  $("#shareOpen").setAttribute("href", link);
  ($("#shareButtonCode") as HTMLTextAreaElement).value = embedCode("botao");
  ($("#shareInlineCode") as HTMLTextAreaElement).value = embedCode("pagina");
  $("#shareOrigin").textContent = location.origin;
  const unit = myUnitId ? units.find((u) => u.id === myUnitId) : undefined;
  $("#shareUnitNote").textContent = unit
    ? "Link, QR Code e código da unidade " + unit.name + ": a página já abre nela, e o cliente pode trocar de unidade."
    : "Um link só para a empresa toda: na página, o cliente escolhe em qual das " + units.length + " unidades quer guardar e vê onde há box livre. Para um link que já abre numa unidade, use o link direto em Unidades.";
  void import("qrcode").then((QR) => QR.toCanvas($("#shareQr") as HTMLCanvasElement, link, { width: 200, margin: 1, color: { dark: "#18221f", light: "#ffffff" } }))
    .catch(() => formMessage("#shareMsg", "Não foi possível gerar o QR Code agora. O link continua valendo."));
}
$("#shareQrDownload").addEventListener("click", async () => {
  const QR = await import("qrcode");
  const url = await QR.toDataURL(($("#shareLink") as HTMLInputElement).value, { width: 1200, margin: 2 });
  const a = document.createElement("a");
  a.href = url;
  a.download = "qrcode-estimativa.png";
  a.click();
});
document.querySelectorAll<HTMLButtonElement>("#share [data-copy]").forEach((button) => button.addEventListener("click", async () => {
  const field = $(button.dataset.copy!) as HTMLInputElement | HTMLTextAreaElement;
  try { await navigator.clipboard.writeText(field.value); }
  catch { field.select(); document.execCommand("copy"); }
  const label = button.textContent;
  button.textContent = "Copiado";
  setTimeout(() => { button.textContent = label; }, 2000);
}));

// ---------------------------------------------------------------------------
// Units: picker at the top, links and catalog by unit, Unidades screen (owners).
const pickKey = () => "boxly-unit:" + tenantId;
async function loadUnits(): Promise<void> {
  try {
    const data = await api("/v1/units");
    units = data.units;
    myUnitId = data.yourUnitId ?? null;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    units = [];
  }
  let saved = "";
  try { saved = localStorage.getItem(pickKey()) ?? ""; } catch { /* private mode */ }
  pickedUnit = myUnitId ? myUnitId : units.some((u) => u.id === saved) ? saved : "";
  document.body.classList.toggle("multi-unit", multiUnit() || Boolean(myUnitId));
  const picker = $("#unitPick") as HTMLSelectElement;
  picker.innerHTML = (myUnitId ? "" : '<option value="">Todas as unidades</option>') +
    units.map((u) => '<option value="' + esc(u.id) + '">' + esc(u.name) + '</option>').join("");
  picker.value = pickedUnit;
  picker.disabled = Boolean(myUnitId);
  ($("#teamUnit") as HTMLSelectElement).innerHTML = unitOptions(null);
  updateUnitContext();
}
/** Customer link, estimator and notes follow the unit being worked on. */
function updateUnitContext(): void {
  if (document.getElementById("share")?.classList.contains("active")) renderShare();
  const link = location.origin + sharePath();
  ($("#customerLink") as HTMLInputElement).value = link;
  $("#openLink").setAttribute("href", link);
  $("#customerNav").setAttribute("href", link);
  $("#customerNavMobile").setAttribute("href", link);
  $("#estimateCustomerLink").setAttribute("href", link);
  $("#estimateCustomerLink").textContent = link.replace(/^https?:\/\//, "");
  document.querySelector("space-estimator")?.setAttribute("unit-id", workUnit());
  const name = unitName(workUnit());
  const all = !myUnitId && !pickedUnit;
  $("#boxUnitNote").textContent = "Catálogo da unidade " + name + "." + (all ? " Para ver o de outra unidade, escolha-a no topo da página." : "");
  $("#estimateUnitNote").textContent = "A estimativa usa o catálogo da unidade " + name + " e fica no histórico dela." + (all ? " Para outra unidade, escolha-a no topo da página." : "");
}
$("#unitPick").addEventListener("change", async () => {
  pickedUnit = ($("#unitPick") as HTMLSelectElement).value;
  try { localStorage.setItem(pickKey(), pickedUnit); } catch { /* private mode */ }
  updateUnitContext();
  $("#estimateDetail").hidden = true;
  $("#quoteDetail").hidden = true;
  try {
    boxes = await api("/v1/boxes?unitId=" + encodeURIComponent(workUnit()));
    renderBoxes();
  } catch (error) { handleFailure(error, "Falha ao carregar o catálogo"); }
  await Promise.all([refreshEstimates(), loadQuotes()]);
});
$("#teamRole").addEventListener("change", () => {
  const owner = ($("#teamRole") as HTMLSelectElement).value === "owner";
  const unit = $("#teamUnit") as HTMLSelectElement;
  unit.disabled = owner;
  if (owner) unit.value = "";
});

let editingUnitId: string | null = null;
function renderUnits(): void {
  $("#unitRows").innerHTML = units.map((u) => {
    const link = location.origin + u.customerPath;
    return '<tr><td><strong>' + esc(u.name) + '</strong><small>' + (u.kind === "matriz" ? "Matriz" : "Filial") + (u.address ? " · " + esc(u.address) : "") + '</small></td><td>' +
      (u.whatsapp ? esc(phone(u.whatsapp)) : '<span class="muted">O da empresa</span>') + '</td><td><input class="unitlink" readonly value="' + esc(link) + '" aria-label="Link de ' + esc(u.name) + '"></td>' +
      '<td><div class="rowactions"><button class="btn light" type="button" data-unit-copy="' + esc(link) + '">Copiar link</button><button class="btn light" type="button" data-unit-edit="' + esc(u.id) + '">Editar</button>' +
      (u.kind === "filial" ? '<button class="btn danger" type="button" data-unit-delete="' + esc(u.id) + '">Excluir</button>' : "") + '</div></td></tr>';
  }).join("") || '<tr><td colspan="4" class="muted">Nenhuma unidade.</td></tr>';
  document.querySelectorAll<HTMLButtonElement>("[data-unit-copy]").forEach((button) => button.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(button.dataset.unitCopy!); } catch { /* the field can be copied by hand */ }
    button.textContent = "Copiado";
    setTimeout(() => { button.textContent = "Copiar link"; }, 2000);
  }));
  document.querySelectorAll<HTMLButtonElement>("[data-unit-edit]").forEach((button) => button.addEventListener("click", () => startUnitEdit(button.dataset.unitEdit!)));
  document.querySelectorAll<HTMLButtonElement>("[data-unit-delete]").forEach((button) => button.addEventListener("click", async () => {
    const unit = units.find((u) => u.id === button.dataset.unitDelete);
    if (!unit || !confirm("Excluir a unidade " + unit.name + "? O catálogo dela é apagado e o link para clientes deixa de funcionar.")) return;
    button.disabled = true;
    try {
      await api("/v1/units/" + encodeURIComponent(unit.id), { method: "DELETE" });
      formMessage("#unitMsg", "Unidade " + unit.name + " excluída.", true);
      await afterUnitChange();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
      formMessage("#unitMsg", error instanceof Error ? error.message : "Não foi possível excluir.");
      button.disabled = false;
    }
  }));
}
function startUnitEdit(id: string): void {
  const unit = units.find((u) => u.id === id);
  if (!unit) return;
  editingUnitId = id;
  ($("#unitName") as HTMLInputElement).value = unit.name;
  ($("#unitWhatsapp") as HTMLInputElement).value = unit.whatsapp ? phone(unit.whatsapp) : "";
  ($("#unitAddress") as HTMLInputElement).value = unit.address ?? "";
  $("#unitFormTitle").textContent = "Editar " + unit.name;
  $("#unitSubmit").textContent = "Salvar alterações";
  $("#unitCancel").hidden = false;
  formMessage("#unitMsg", "");
  $("#unitForm").scrollIntoView({ behavior: "smooth", block: "center" });
  ($("#unitName") as HTMLInputElement).focus();
}
function endUnitEdit(): void {
  editingUnitId = null;
  ($("#unitForm") as HTMLFormElement).reset();
  $("#unitFormTitle").textContent = "Adicionar filial";
  $("#unitSubmit").textContent = "Adicionar filial";
  $("#unitCancel").hidden = true;
}
$("#unitCancel").addEventListener("click", endUnitEdit);
async function afterUnitChange(): Promise<void> {
  await loadUnits();
  renderUnits();
  // The team list shows unit names.
  if (document.querySelector("#team.active")) await loadTeam();
}
$("#unitForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#unitSubmit") as HTMLButtonElement;
  const body = JSON.stringify({ name: ($("#unitName") as HTMLInputElement).value, whatsapp: ($("#unitWhatsapp") as HTMLInputElement).value, address: ($("#unitAddress") as HTMLInputElement).value });
  button.disabled = true;
  try {
    const editing = editingUnitId;
    const unit = await api(editing ? "/v1/units/" + encodeURIComponent(editing) : "/v1/units", { method: editing ? "PATCH" : "POST", headers: { "content-type": "application/json" }, body });
    endUnitEdit();
    formMessage("#unitMsg", editing ? "Unidade " + unit.name + " salva." : "Filial " + unit.name + " criada. Link para os clientes dela: " + location.origin + unit.customerPath, true);
    await afterUnitChange();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    formMessage("#unitMsg", error instanceof Error ? error.message : "Não foi possível salvar.");
  } finally { button.disabled = false; }
});

// ---------------------------------------------------------------------------
// Empresas (platform admin): each client company with its first owner.
let companies: any[] = [];
function billingBadge(b: Billing): string {
  if (!b.paidUntil) return '<span class="badge off">Sem cobrança</span>';
  if (b.blocked) return '<span class="badge new">Bloqueada</span><small>venceu em ' + dateBR(b.paidUntil) + '</small>';
  if (b.daysLeft !== null && b.daysLeft <= 5) return '<span class="badge new">' + (b.daysLeft === 0 ? "Vence hoje" : "Vence em " + b.daysLeft + (b.daysLeft === 1 ? " dia" : " dias")) + '</span><small>' + dateBR(b.paidUntil) + '</small>';
  return '<span class="badge">Em dia</span><small>vence em ' + dateBR(b.paidUntil) + '</small>';
}
/** One limit as a bar: green, yellow from 80%, red above the limit; grey when unlimited. */
function meter(label: string, used: number, limit: number | null, own = false): string {
  const ratio = limit === null ? 0 : limit === 0 ? (used > 0 ? 2 : 1) : used / limit;
  const tone = limit === null ? "free" : ratio > 1 ? "over" : ratio >= 0.8 ? "warn" : "ok";
  const width = limit === null ? 100 : Math.min(100, Math.round(ratio * 100));
  return '<div class="meter ' + tone + '"><b>' + label + '</b><span>' + used + (limit === null ? " · sem limite" : " de " + limit) + (own ? " *" : "") + '</span><i><em style="width:' + width + '%"></em></i>' +
    (tone === "over" ? "<small>" + (used - limit!) + " acima do limite</small>" : "") + "</div>";
}
const shortDate = (iso: string) => iso.slice(8, 10) + "/" + iso.slice(5, 7);
function usageMeters(p: any, quotes30d?: number): string {
  const own = p.overrides ?? {};
  return '<div class="meters">' + meter("Unidades", p.usage.units, p.limits.units, own.maxUnits != null) + meter("Equipe", p.usage.members, p.limits.members, own.maxMembers != null) +
    meter("Estimativas", p.usage.estimates, p.limits.estimates, own.maxEstimates != null) +
    '<small class="muted">Ciclo ' + shortDate(p.cycle.start) + " a " + shortDate(p.cycle.end) + (p.limits.blockEstimates ? " · bloqueia ao atingir" : "") +
    (quotes30d !== undefined ? " · 30 dias: " + quotes30d + (quotes30d === 1 ? " cotação" : " cotações") : "") + (Object.values(own).some((v) => v != null) ? " · * limite desta empresa" : "") + "</small></div>";
}
async function loadCompanies(): Promise<void> {
  try {
    const [data] = await Promise.all([api("/v1/admin/tenants"), loadPlans(), loadAiOptions().catch(() => undefined)]);
    fillPlanSelect($("#companyPlan") as HTMLSelectElement, null);
    companies = data.tenants;
    $("#companyRows").innerHTML = companies.map((t: any) => '<tr><td><strong>' + esc(t.name) + '</strong><small>' + esc(t.id) + ' · desde ' +
      new Date(t.createdAt).toLocaleDateString("pt-BR") + '</small></td><td>' + (t.owners.length ? t.owners.map(esc).join("<br>") : '<span class="muted">Sem dono</span>') +
      '</td><td>' + (t.billing.plan ? '<strong>' + esc(t.billing.planName ?? t.billing.plan) + '</strong>' + (typeof t.billing.planPrice === "number" ? " · " + brl(t.billing.planPrice) : "") + "<br>" : '<span class="muted">Sem plano</span><br>') +
      billingBadge(t.billing) + '</td><td>' + usageMeters(t.plan, t.quotes30d) + '</td><td>' + aiPicker(t) +
      '</td><td><a href="' + esc(t.customerPath) + '" target="_blank" rel="noopener">' + esc(t.customerPath) + '</a></td><td><div class="companyactions">' +
      (t.billing.paidUntil ? '<button class="btn light paid" type="button" data-id="' + esc(t.id) + '">Pagamento recebido</button>' : "") +
      '<button class="btn light billing" type="button" data-id="' + esc(t.id) + '">Plano e cobrança</button></div></td></tr>').join("") ||
      '<tr><td colspan="7" class="muted">Nenhuma empresa.</td></tr>';
    document.querySelectorAll<HTMLSelectElement>("#companyRows .aipick").forEach((select) => select.addEventListener("change", () => void saveAi(select)));
    document.querySelectorAll<HTMLButtonElement>("#companyRows .paid").forEach((button) => button.addEventListener("click", () => void recordPayment(button.dataset.id!)));
    document.querySelectorAll<HTMLButtonElement>("#companyRows .billing").forEach((button) => button.addEventListener("click", () => openBilling(button.dataset.id!)));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    $("#companyRows").innerHTML = '<tr><td colspan="7">' + esc(error instanceof Error ? error.message : "Não foi possível carregar as empresas.") + '</td></tr>';
  }
}
/** Empresas → IA das estimativas: the site's default, or one AI and model for this company. */
const aiLabel = (provider: string, model: string) => (COMPARE_NAMES[provider] ?? provider) + " · " + model;
function aiPicker(company: any): string {
  if (!compareProviders.length) return '<span class="muted">' + (company.vision?.provider ? esc(aiLabel(company.vision.provider, company.vision.model ?? "padrão")) : "Padrão do sistema") + "</span>";
  const current = company.vision?.provider ? company.vision.provider + "|" + (company.vision.model ?? compareProviders.find((p) => p.id === company.vision.provider)?.defaultModel ?? "") : "";
  let options = '<option value="">Padrão do sistema' + (compareActive ? " (" + esc(aiLabel(compareActive.provider, compareActive.model)) + ")" : "") + "</option>";
  let found = current === "";
  for (const p of compareProviders) {
    options += '<optgroup label="' + esc(COMPARE_NAMES[p.id] ?? p.id) + '">' + p.models.map((m) => {
      const value = p.id + "|" + m.id;
      if (value === current) found = true;
      return '<option value="' + esc(value) + '"' + (value === current ? " selected" : "") + (p.configured || value === current ? "" : " disabled") + ">" + esc(aiLabel(p.id, m.id)) + (p.configured ? "" : " (sem chave)") + "</option>";
    }).join("") + "</optgroup>";
  }
  if (!found) options += '<option value="' + esc(current) + '" selected>' + esc(aiLabel(company.vision.provider, company.vision.model ?? "padrão")) + "</option>";
  return '<select class="aipick" aria-label="IA das estimativas de ' + esc(company.name) + '" data-id="' + esc(company.id) + '" data-current="' + esc(current) + '">' + options + '</select><span class="aimsg"></span>';
}
async function saveAi(select: HTMLSelectElement): Promise<void> {
  const note = select.nextElementSibling as HTMLElement;
  const [provider, model] = select.value ? select.value.split("|") : [null, null];
  select.disabled = true;
  try {
    await api("/v1/admin/tenants/" + encodeURIComponent(select.dataset.id!) + "/vision", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider, model }) });
    select.dataset.current = select.value;
    const company = companies.find((t) => t.id === select.dataset.id);
    if (company) company.vision = { provider, model };
    note.className = "aimsg ok";
    note.textContent = "Salvo. Vale para a próxima estimativa.";
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    select.value = select.dataset.current ?? "";
    note.className = "aimsg err";
    note.textContent = error instanceof Error ? error.message : "Não foi possível salvar.";
  } finally { select.disabled = false; }
}
async function recordPayment(id: string): Promise<void> {
  const company = companies.find((t) => t.id === id);
  if (!company) return;
  const answer = prompt("Pagamento recebido de " + company.name + ".\nQuantos meses foram pagos? (1 = mensal, 12 = anual)", "1");
  if (answer === null) return;
  const months = Number(answer.trim());
  if (!Number.isInteger(months) || months < 1 || months > 24) { alert("Informe um número de meses entre 1 e 24."); return; }
  try {
    const result = await api("/v1/admin/tenants/" + encodeURIComponent(id) + "/payments", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ months }) });
    alert(company.name + ": pago até " + dateBR(result.billing.paidUntil) + "." + (company.billing.blocked ? " O acesso foi liberado." : ""));
    await loadCompanies();
  } catch (error) { handleFailure(error, "Não foi possível registrar o pagamento."); }
}
let billingCompanyId: string | null = null;
function openBilling(id: string): void {
  const company = companies.find((t) => t.id === id);
  if (!company) return;
  billingCompanyId = id;
  $("#billingTitle").textContent = "Plano e cobrança · " + company.name;
  fillPlanSelect($("#billingPlan") as HTMLSelectElement, company.billing.plan);
  const own = company.plan.overrides;
  ($("#billingMaxUnits") as HTMLInputElement).value = own.maxUnits ?? "";
  ($("#billingMaxMembers") as HTMLInputElement).value = own.maxMembers ?? "";
  ($("#billingMaxEstimates") as HTMLInputElement).value = own.maxEstimates ?? "";
  limitPlaceholders();
  ($("#billingPrice") as HTMLInputElement).value = typeof company.billing.planPrice === "number" ? String(company.billing.planPrice) : "";
  ($("#billingPayUrl") as HTMLInputElement).value = company.billing.paymentUrl ?? "";
  ($("#billingDue") as HTMLInputElement).value = company.billing.paidUntil ?? "";
  ($("#billingMsg") as HTMLElement).hidden = true;
  $("#billingCard").hidden = false;
  $("#billingCard").scrollIntoView({ behavior: "smooth", block: "center" });
}
// Choosing a plan fills in its list price when the price is still empty.
document.querySelectorAll<HTMLSelectElement>(".planpick").forEach((select) => select.addEventListener("change", () => {
  const price = select.closest("form")!.querySelector<HTMLInputElement>('input[type="number"]')!;
  const listPrice = plans.find((p) => p.id === select.value)?.price;
  if (listPrice && !price.value) price.value = String(listPrice);
  if (select.id === "billingPlan") limitPlaceholders();
}));
/** Blank company limits show the plan's own. */
function limitPlaceholders(): void {
  const plan = plans.find((p) => p.id === ($("#billingPlan") as HTMLSelectElement).value);
  const text = (value: number | null | undefined) => "Do plano: " + (value === null || value === undefined ? "sem limite" : value);
  ($("#billingMaxUnits") as HTMLInputElement).placeholder = text(plan?.maxUnits);
  ($("#billingMaxMembers") as HTMLInputElement).placeholder = text(plan?.maxMembers);
  ($("#billingMaxEstimates") as HTMLInputElement).placeholder = text(plan?.maxEstimates);
}
const limitValue = (selector: string) => { const v = ($(selector) as HTMLInputElement).value.trim(); return v === "" ? null : Number(v); };
$("#billingCancel").addEventListener("click", () => { $("#billingCard").hidden = true; billingCompanyId = null; });
$("#billingForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!billingCompanyId) return;
  const button = (event.currentTarget as HTMLFormElement).querySelector("button[type=submit]") as HTMLButtonElement;
  const price = ($("#billingPrice") as HTMLInputElement).value.trim();
  const payload = {
    plan: ($("#billingPlan") as HTMLSelectElement).value || null,
    planPrice: price ? Number(price) : null,
    paymentUrl: ($("#billingPayUrl") as HTMLInputElement).value.trim() || null,
    paidUntil: ($("#billingDue") as HTMLInputElement).value || null,
    maxUnits: limitValue("#billingMaxUnits"), maxMembers: limitValue("#billingMaxMembers"), maxEstimates: limitValue("#billingMaxEstimates"),
  };
  button.disabled = true;
  try {
    await api("/v1/admin/tenants/" + encodeURIComponent(billingCompanyId), { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    $("#billingCard").hidden = true;
    billingCompanyId = null;
    await loadCompanies();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    formMessage("#billingMsg", error instanceof Error ? error.message : "Não foi possível salvar o plano e a cobrança.");
  } finally { button.disabled = false; }
});
$("#companyForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const button = form.querySelector("button[type=submit]") as HTMLButtonElement;
  const id = ($("#companyId") as HTMLInputElement).value.trim();
  const price = ($("#companyPrice") as HTMLInputElement).value.trim();
  const payUrl = ($("#companyPayUrl") as HTMLInputElement).value.trim();
  const due = ($("#companyDue") as HTMLInputElement).value;
  const plan = ($("#companyPlan") as HTMLSelectElement).value;
  const payload = {
    name: ($("#companyName") as HTMLInputElement).value, ownerEmail: ($("#companyOwner") as HTMLInputElement).value, ...(id ? { id } : {}),
    ...(plan ? { plan } : {}), ...(price ? { planPrice: Number(price) } : {}), ...(payUrl ? { paymentUrl: payUrl } : {}), ...(due ? { paidUntil: due } : {}),
  };
  formMessage("#companyMsg", "");
  button.disabled = true;
  try {
    const result = await api("/v1/admin/tenants", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    form.reset();
    const { tenant, owner } = result;
    const lines = ["Olá! A área da equipe da " + tenant.name + " no Boxly está pronta.", "", "Endereço: " + location.origin + "/equipe/", "E-mail: " + owner.email];
    if (owner.temporaryPassword) lines.push("Senha temporária: " + owner.temporaryPassword, "", "No primeiro acesso, você vai criar uma senha só sua.");
    else lines.push("", "Entre com a senha que você já usa no Boxly.");
    if (tenant.billing?.paymentUrl) lines.push("", "Link para a assinatura mensal" + (tenant.billing.planPrice ? " (" + brl(tenant.billing.planPrice) + ")" : "") + ": " + tenant.billing.paymentUrl);
    lines.push("", "Depois, preencha Operação (nome, WhatsApp e dados da empresa), o Catálogo de boxes e, se tiver filiais, Unidades.", "", "Link para os seus clientes estimarem o espaço: " + location.origin + tenant.customerPath);
    const message = lines.join("\n");
    $("#companyResultTitle").textContent = "Empresa " + tenant.name + " criada";
    $("#companyResultHint").textContent = owner.temporaryPassword
      ? "Envie a mensagem abaixo para o dono. A senha temporária aparece só agora: copie antes de fechar."
      : "Este e-mail já tinha uma conta de login, então a senha continua a mesma. Avise o dono:";
    ($("#companyMessage") as HTMLTextAreaElement).value = message;
    $("#mailCompanyMessage").setAttribute("href", "mailto:" + encodeURIComponent(owner.email) + "?subject=" + encodeURIComponent("Seu acesso ao Boxly") + "&body=" + encodeURIComponent(message));
    $("#companyResult").hidden = false;
    $("#companyResult").scrollIntoView({ behavior: "smooth", block: "center" });
    await loadCompanies();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    formMessage("#companyMsg", error instanceof Error ? error.message : "Não foi possível criar a empresa.");
  } finally { button.disabled = false; }
});
$("#copyCompanyMessage").addEventListener("click", async () => {
  const area = $("#companyMessage") as HTMLTextAreaElement;
  try { await navigator.clipboard.writeText(area.value); }
  catch { area.select(); document.execCommand("copy"); }
  $("#copyCompanyMessage").textContent = "Copiada";
  setTimeout(() => { $("#copyCompanyMessage").textContent = "Copiar mensagem"; }, 2000);
});
$("#closeCompanyResult").addEventListener("click", () => {
  $("#companyResult").hidden = true;
  ($("#companyMessage") as HTMLTextAreaElement).value = "";
});

// ---------------------------------------------------------------------------
// Planos (platform admin): what each plan costs and allows.
interface PlanRow { id: string; name: string; price: number | null; maxUnits: number | null; maxMembers: number | null; maxEstimates: number | null; blockEstimates: boolean; active: boolean; companies: number }
let plans: PlanRow[] = [];
let editingPlanId: string | null = null;
async function loadPlans(): Promise<void> {
  try { plans = (await api("/v1/admin/plans")).plans; }
  catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    $("#planRows").innerHTML = '<tr><td colspan="7">' + esc(error instanceof Error ? error.message : "Não foi possível carregar os planos.") + "</td></tr>";
  }
}
/** Active plans, plus the company's own plan when it was retired. */
function fillPlanSelect(select: HTMLSelectElement, currentPlan: string | null | undefined): void {
  const options = plans.filter((p) => p.active || p.id === currentPlan);
  select.innerHTML = '<option value="">Sem plano</option>' + options.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + (p.price !== null ? " · " + brl(p.price) : "") + (p.active ? "" : " (fora de venda)") + "</option>").join("");
  if (currentPlan && !options.some((p) => p.id === currentPlan)) select.insertAdjacentHTML("beforeend", '<option value="' + esc(currentPlan) + '">' + esc(currentPlan) + "</option>");
  select.value = currentPlan ?? "";
}
const limitText = (value: number | null) => value === null ? '<span class="muted">Sem limite</span>' : String(value);
function renderPlans(): void {
  $("#planRows").innerHTML = plans.map((p) => '<tr' + (p.active ? "" : ' class="planoff"') + '><td><strong>' + esc(p.name) + "</strong><small>" + esc(p.id) + (p.active ? "" : " · fora de venda") + "</small></td><td>" +
    (p.price !== null ? brl(p.price) : '<span class="muted">A combinar</span>') + "</td><td>" + limitText(p.maxUnits) + "</td><td>" + limitText(p.maxMembers) + "</td><td>" + limitText(p.maxEstimates) +
    (p.maxEstimates !== null ? "<small>" + (p.blockEstimates ? "bloqueia ao atingir" : "avisa e continua") + "</small>" : "") + "</td><td>" + p.companies +
    '</td><td><button class="btn light editplan" type="button" data-id="' + esc(p.id) + '">Editar</button></td></tr>').join("") || '<tr><td colspan="7" class="muted">Nenhum plano.</td></tr>';
  document.querySelectorAll<HTMLButtonElement>("#planRows .editplan").forEach((button) => button.addEventListener("click", () => editPlan(button.dataset.id!)));
}
const planInput = (id: string) => $(id) as HTMLInputElement;
function editPlan(id: string): void {
  const plan = plans.find((p) => p.id === id);
  if (!plan) return;
  editingPlanId = id;
  $("#planFormTitle").textContent = "Editar plano " + plan.name;
  planInput("#planName").value = plan.name;
  planInput("#planPrice").value = plan.price === null ? "" : String(plan.price);
  planInput("#planMaxUnits").value = plan.maxUnits === null ? "" : String(plan.maxUnits);
  planInput("#planMaxMembers").value = plan.maxMembers === null ? "" : String(plan.maxMembers);
  planInput("#planMaxEstimates").value = plan.maxEstimates === null ? "" : String(plan.maxEstimates);
  planInput("#planBlock").checked = plan.blockEstimates;
  planInput("#planActive").checked = plan.active;
  $("#planSubmit").textContent = "Salvar plano";
  $("#planCancel").hidden = false;
  formMessage("#planMsg", plan.companies ? "Este plano tem " + plan.companies + (plan.companies === 1 ? " empresa" : " empresas") + ". Os limites novos valem para elas na hora; o preço novo, só para as próximas." : "");
  $("#planCard").scrollIntoView({ behavior: "smooth", block: "center" });
}
function endPlanEdit(): void {
  editingPlanId = null;
  ($("#planForm") as HTMLFormElement).reset();
  $("#planFormTitle").textContent = "Novo plano";
  $("#planSubmit").textContent = "Criar plano";
  $("#planCancel").hidden = true;
}
$("#planCancel").addEventListener("click", () => { endPlanEdit(); formMessage("#planMsg", ""); });
$("#planForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const number = (id: string) => { const v = planInput(id).value.trim(); return v === "" ? null : Number(v); };
  const payload = {
    name: planInput("#planName").value, price: number("#planPrice"),
    maxUnits: number("#planMaxUnits"), maxMembers: number("#planMaxMembers"), maxEstimates: number("#planMaxEstimates"),
    blockEstimates: planInput("#planBlock").checked, active: planInput("#planActive").checked,
  };
  const button = $("#planSubmit") as HTMLButtonElement;
  button.disabled = true;
  try {
    const editing = editingPlanId;
    plans = (await api(editing ? "/v1/admin/plans/" + encodeURIComponent(editing) : "/v1/admin/plans", { method: editing ? "PATCH" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })).plans;
    endPlanEdit();
    renderPlans();
    formMessage("#planMsg", editing ? "Plano " + payload.name.trim() + " salvo." : "Plano " + payload.name.trim() + " criado. Ele já aparece na escolha de plano das empresas.", true);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    formMessage("#planMsg", error instanceof Error ? error.message : "Não foi possível salvar o plano.");
  } finally { button.disabled = false; }
});

// Seu plano (owners): use against the limits in Operação, and a warning on the home near the allowance.
async function loadMyPlan(): Promise<void> {
  const owner = document.body.classList.contains("is-owner");
  if (!owner) { $("#planAlert").hidden = true; return; }
  let status: any;
  try { status = await api("/v1/plan"); } catch { return; }
  const billing = current?.tenant.billing;
  $("#planUsageCard").hidden = false;
  $("#planUsage").innerHTML = '<p style="margin:0 0 10px"><b>' + esc(status.plan?.name ?? "Sem plano definido") + "</b>" +
    (typeof billing?.planPrice === "number" ? " · " + brl(billing.planPrice) : "") + "</p>" + usageMeters(status);
  const { estimates } = status.limits;
  const used = status.usage.estimates;
  const alert = $("#planAlert");
  alert.hidden = true;
  if (estimates === null || estimates === undefined || used < estimates * 0.8) return;
  const until = " (o ciclo vai até " + dateBR(status.cycle.end) + ")";
  const name = status.plan ? "do plano " + status.plan.name : "do seu plano";
  const count = estimates + (estimates === 1 ? " estimativa" : " estimativas");
  alert.textContent = used < estimates
    ? "Você já usou " + used + " de " + estimates + " estimativas " + name + " neste ciclo" + until + "."
    : status.limits.blockEstimates
      ? "Você chegou ao limite de " + count + " " + name + " neste ciclo. Novas estimativas ficam pausadas até " + dateBR(status.cycle.end) + ". Para ampliar, fale com a Boxly."
      : "Você passou do limite de " + count + " " + name + " neste ciclo (" + used + " até agora). O atendimento continua normalmente; para ampliar o plano, fale com a Boxly.";
  alert.classList.toggle("over", used >= estimates);
  alert.hidden = false;
}

async function init(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const token = params.get("redefinir");
  if (token) { await openReset(token); return; }
  try {
    const session = await api("/v1/auth/session");
    applySession(session);
    if (session.user.mustChangePassword) return;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
      // 401: not signed in (no message needed). 403: signed in without access to any operation.
      showLogin(error.status === 403 || error.code === "session_expired" ? error.message : undefined);
      return;
    }
    showLogin("Não foi possível conectar à API. " + await diagnose(error));
    return;
  }
  await loadData();
}
init();

// ---------------------------------------------------------------------------
// Comparar IA (Boxly menu): the same photos on two AI models, side by side.
interface CompareModel { id: string; price: [number, number] | null }
interface CompareProvider { id: "openai" | "anthropic" | "demo"; configured: boolean; defaultModel: string; models: CompareModel[] }
interface CompareRun {
  provider: string; model: string; durationMs: number; inputTokens: number | null; outputTokens: number | null; costUsd: number | null;
  confidence: string; warnings: string[]; items: any[]; totalVolumeM3: number; floorAreaM2: number;
  box: { id: string; label: string; areaM2: number } | null; unit: { id: string; name: string };
}
const COMPARE_NAMES: Record<string, string> = { openai: "OpenAI", anthropic: "Claude", demo: "Demonstração" };
let compareProviders: CompareProvider[] = [];
/** Photos already sent, kept while the same files stay chosen (a second run does not upload again). */
let comparePhotos: { key: string; assets: { assetId: string; sha256: string }[] } | null = null;
let compareThumbs: string[] = [];

let compareActive: { provider: string; model: string } | null = null;
/** AIs, models and keys on the server (Comparar IA and Empresas → IA das estimativas). */
async function loadAiOptions(): Promise<void> {
  if (compareProviders.length) return;
  const options = await api("/v1/admin/vision-compare");
  compareProviders = options.providers;
  compareActive = options.active;
}
async function loadCompare(): Promise<void> {
  fillRightBox();
  if ($("#cmpA").childElementCount) return;
  try { await loadAiOptions(); }
  catch (error) { handleFailure(error, "Não foi possível carregar as opções."); return; }
  const options = compareProviders.map((p) => '<optgroup label="' + esc(COMPARE_NAMES[p.id] ?? p.id) + '">' + p.models.map((m) =>
    '<option value="' + esc(p.id + "|" + m.id) + '"' + (p.configured ? "" : " disabled") + ">" + esc(m.id) +
    (p.configured ? (m.price ? " · US$ " + m.price.join(" / ") + " por milhão" : "") : " (sem chave)") + "</option>").join("") + "</optgroup>").join("");
  for (const id of ["#cmpA", "#cmpB"]) ($(id) as HTMLSelectElement).innerHTML = '<option value="">Não testar</option>' + options;
  const first = (provider: string) => { const p = compareProviders.find((x) => x.id === provider); return p?.configured ? p.id + "|" + p.defaultModel : ""; };
  const demo = first("demo");
  ($("#cmpA") as HTMLSelectElement).value = first("openai") || demo;
  ($("#cmpB") as HTMLSelectElement).value = first("anthropic") || demo;
  const missing = compareProviders.filter((p) => p.id !== "demo" && !p.configured).map((p) => (p.id === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY"));
  $("#cmpNote").textContent = missing.length
    ? "Para liberar a outra IA, cadastre " + missing.join(" e ") + " na Vercel (projeto, Settings → Environment Variables) e faça um novo deploy. Não é preciso trocar o VISION_PROVIDER: o site continua usando a IA atual."
    : "As duas IAs estão liberadas. O site dos clientes continua usando a IA do VISION_PROVIDER.";
}
function fillRightBox(): void {
  const select = $("#cmpRight") as HTMLSelectElement;
  const value = select.value;
  select.innerHTML = '<option value="">Não sei / não informar</option>' + boxes.map((b) => '<option value="' + esc(b.id) + '">' + esc(b.label) + "</option>").join("");
  select.value = boxes.some((b) => b.id === value) ? value : "";
}
$("#cmpFiles").addEventListener("change", () => {
  compareThumbs.forEach((url) => URL.revokeObjectURL(url));
  const files = [...(($("#cmpFiles") as HTMLInputElement).files ?? [])];
  compareThumbs = files.slice(0, 8).map((file) => URL.createObjectURL(file));
  $("#cmpThumbs").innerHTML = compareThumbs.map((url, i) => '<img src="' + url + '" alt="Foto ' + (i + 1) + '">').join("");
  comparePhotos = null;
  formMessage("#cmpMsg", files.length > 8 ? "Só as 8 primeiras fotos serão usadas." : "");
});
async function sendComparePhotos(files: File[]): Promise<{ assetId: string; sha256: string }[]> {
  const key = files.map((f) => f.name + ":" + f.size + ":" + f.lastModified).join("|");
  if (comparePhotos?.key === key) return comparePhotos.assets;
  const assets = [];
  for (const [index, file] of files.entries()) {
    formMessage("#cmpMsg", "Enviando foto " + (index + 1) + " de " + files.length + "...");
    const form = new FormData();
    form.append("file", await prepareImage(file), file.name.replace(/\.[^.]+$/, "") + ".jpg");
    const uploaded = await api("/v1/uploads", { method: "POST", body: form });
    assets.push({ assetId: uploaded.assetId, sha256: uploaded.sha256 });
  }
  comparePhotos = { key, assets };
  return assets;
}
const kindOf = (name: string) => categoryLabel(name).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ")
  .split(/\s+/).find((w) => w.length > 2 && !["com", "para", "dos", "das"].includes(w)) ?? name.toLowerCase();
const seconds = (ms: number) => formatNumber(ms / 1000, 1) + " s";
const usd = (value: number | null) => value === null ? "—" : "US$ " + (value < 0.01 ? value.toFixed(4) : value.toFixed(3)).replace(".", ",");
const perThousand = (value: number | null) => value === null ? "" : "≈ US$ " + formatNumber(value * 1000, 2) + " a cada mil análises";

function compareColumn(slot: string, label: string, run: CompareRun | { error: string } | null, otherKinds: Set<string> | null, right: string): string {
  const head = '<div class="sectionhead"><h2>' + esc(slot) + "</h2></div><p class=\"muted\" style=\"margin:0\">" + esc(label) + "</p>";
  if (!run) return '<div class="card cmpcol">' + head + '<p class="muted">Analisando as fotos... (pode levar até 1 minuto)</p></div>';
  if ("error" in run) return '<div class="card cmpcol">' + head + '<p class="formmsg">' + esc(run.error) + "</p></div>";
  const verdict = !right ? "" : run.box?.id === right ? ' <span class="cmpok">✓ certo</span>' : ' <span class="cmpbad">✗ errado</span>';
  const rows = run.items.map((item) => {
    const only = otherKinds && !otherKinds.has(kindOf(item.category)) ? '<span class="cmponly">só nesta</span>' : "";
    const d = item.dimensionsM;
    return "<tr><td>" + esc(categoryLabel(item.category)) + only + "</td><td>" + item.quantity + "</td><td>" + [d.length, d.width, d.height].map((n: number) => formatNumber(n, 2)).join(" × ") +
      "</td><td>" + formatNumber(itemVolumeM3(item), 2) + "</td></tr>";
  }).join("") || '<tr><td colspan="4" class="muted">Nenhum item encontrado.</td></tr>';
  return '<div class="card cmpcol">' + head +
    '<div class="cmpstats"><div><small>Box sugerido</small><b>' + esc(run.box ? run.box.label : "Nenhum cabe") + verdict + "</b></div><div><small>Volume total</small><b>" + formatNumber(run.totalVolumeM3, 2) +
    " m³</b></div><div><small>Área de piso</small><b>" + formatNumber(run.floorAreaM2, 2) + " m²</b></div><div><small>Tempo</small><b>" + seconds(run.durationMs) +
    "</b></div><div><small>Custo desta análise</small><b>" + usd(run.costUsd) + "</b><small>" + esc(perThousand(run.costUsd)) + "</small></div><div><small>Tokens (entrada / saída)</small><b>" +
    (run.inputTokens === null ? "—" : run.inputTokens.toLocaleString("pt-BR") + " / " + (run.outputTokens ?? 0).toLocaleString("pt-BR")) + "</b></div></div>" +
    '<div class="tablewrap"><table><thead><tr><th>Item</th><th>Qtd</th><th>C × L × A (m)</th><th>m³</th></tr></thead><tbody>' + rows + "</tbody></table></div>" +
    (run.warnings.length ? '<ul class="cmpwarn">' + run.warnings.map((w) => "<li>" + esc(w) + "</li>").join("") + "</ul>" : "") +
    '<p class="muted" style="margin:8px 0 0;font-size:11px">Modelo respondido: ' + esc(run.model) + " · catálogo: " + esc(run.unit.name) + " · " + run.items.length + (run.items.length === 1 ? " item" : " itens") + "</p></div>";
}
function compareSummary(slots: { slot: string; label: string; run: CompareRun | { error: string } | null }[], right: string): void {
  const done = slots.filter((s): s is { slot: string; label: string; run: CompareRun } => !!s.run && !("error" in s.run));
  ($("#cmpSummaryWrap") as HTMLElement).hidden = done.length < 2;
  if (done.length < 2) return;
  $("#cmpSummaryHead").innerHTML = "<tr><th></th>" + done.map((s) => "<th>" + esc(s.slot) + '<br><small style="text-transform:none;letter-spacing:0">' + esc(s.label) + "</small></th>").join("") + "</tr>";
  const line = (name: string, cell: (r: CompareRun) => string) => "<tr><td>" + name + "</td>" + done.map((s) => "<td>" + cell(s.run) + "</td>").join("") + "</tr>";
  const base = done[0]!.run.totalVolumeM3;
  $("#cmpSummary").innerHTML =
    line("Box sugerido", (r) => esc(r.box?.label ?? "Nenhum cabe") + (!right ? "" : r.box?.id === right ? ' <span class="cmpok">✓</span>' : ' <span class="cmpbad">✗</span>')) +
    line("Volume", (r) => formatNumber(r.totalVolumeM3, 2) + " m³" + (r === done[0]!.run || !base ? "" : " <small>(" + (r.totalVolumeM3 >= base ? "+" : "") + formatNumber((r.totalVolumeM3 / base - 1) * 100, 0) + "% vs IA 1)</small>")) +
    line("Área de piso", (r) => formatNumber(r.floorAreaM2, 2) + " m²") +
    line("Itens", (r) => String(r.items.reduce((n, i) => n + i.quantity, 0)) + " <small>(" + r.items.length + " linhas)</small>") +
    line("Tempo", (r) => seconds(r.durationMs)) +
    line("Custo", (r) => usd(r.costUsd));
}
$("#cmpForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const files = [...(($("#cmpFiles") as HTMLInputElement).files ?? [])].slice(0, 8);
  const picks = [["IA 1", ($("#cmpA") as HTMLSelectElement).value], ["IA 2", ($("#cmpB") as HTMLSelectElement).value]].filter(([, v]) => v) as [string, string][];
  if (!files.length) { formMessage("#cmpMsg", "Escolha de 1 a 8 fotos."); return; }
  if (!picks.length) { formMessage("#cmpMsg", "Escolha pelo menos uma IA."); return; }
  const button = $("#cmpRun") as HTMLButtonElement;
  button.disabled = true;
  const right = ($("#cmpRight") as HTMLSelectElement).value;
  const slots = picks.map(([slot, value]) => {
    const [provider, model] = value.split("|") as [string, string];
    return { slot, provider, model, label: (COMPARE_NAMES[provider] ?? provider) + " · " + model, run: null as CompareRun | { error: string } | null };
  });
  const render = () => {
    const kinds = slots.map((s) => s.run && !("error" in s.run) ? new Set(s.run.items.map((i) => kindOf(i.category))) : null);
    $("#cmpResults").innerHTML = slots.map((s, i) => {
      const other = slots.length === 2 ? kinds[1 - i] ?? null : null;
      return compareColumn(s.slot, s.label, s.run, other, right);
    }).join("");
    compareSummary(slots, right);
  };
  try {
    const photos = await sendComparePhotos(files);
    formMessage("#cmpMsg", "Fotos enviadas. As IAs estão analisando ao mesmo tempo...", true);
    render();
    await Promise.all(slots.map(async (s) => {
      try {
        s.run = await api("/v1/admin/vision-compare", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: s.provider, model: s.model, photos, unitId: workUnit() }) });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) throw error;
        if (error instanceof ApiError && error.code === "invalid_photo_reference") comparePhotos = null;
        s.run = { error: error instanceof Error ? error.message : "Falha na análise." };
      }
      render();
    }));
    formMessage("#cmpMsg", "Pronto. Para testar outro modelo com as mesmas fotos, troque a IA e clique em Comparar de novo.", true);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    formMessage("#cmpMsg", error instanceof Error ? error.message : "Não foi possível comparar.");
  } finally { button.disabled = false; }
});
