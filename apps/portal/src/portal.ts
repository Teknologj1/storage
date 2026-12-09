import { formatNumber, statusLabel } from "@espaco/estimation";
const API = "/api";
const TENANT = "demo-tenant";
const $ = (selector: string) => document.querySelector(selector) as HTMLElement;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
let boxes: any[] = [];
let estimates: any[] = [];
/** Box measures without forced decimals: 1,5 · 2 · 2,5. */
const meters = (value: number) => Number(value).toLocaleString("pt-BR", { maximumFractionDigits: 2 });

async function api(path: string, init?: RequestInit): Promise<any> {
  const response = await fetch(API + path, init);
  const text = await response.text();
  let data: any;
  try { data = text ? JSON.parse(text) : {}; }
  catch { throw new Error("A API respondeu de forma inesperada (HTTP " + response.status + ")."); }
  if (!response.ok) throw new Error(data.message ?? data.error ?? "Falha na API (HTTP " + response.status + ")");
  return data;
}
function go(view: string): void {
  document.querySelectorAll(".view").forEach((el) => el.classList.toggle("active", el.id === view));
  document.querySelectorAll("[data-view]").forEach((el) => el.classList.toggle("active", el.getAttribute("data-view") === view));
  const names: Record<string, string> = { home: "Visão geral", estimate: "Nova estimativa", boxes: "Catálogo de boxes", history: "Histórico" };
  $("#crumb").textContent = names[view] ?? "Boxly";
  document.title = (names[view] ? names[view] + " · " : "") + "Boxly";
  if (view === "boxes") renderBoxes();
  if (view === "history") renderHistory();
}
document.querySelectorAll<HTMLElement>("[data-view]").forEach((el) => el.addEventListener("click", () => go(el.dataset.view!)));
document.querySelectorAll<HTMLElement>("[data-go]").forEach((el) => el.addEventListener("click", () => go(el.dataset.go!)));

function renderBoxes(): void {
  $("#boxCount").textContent = String(boxes.length);
  $("#boxRows").innerHTML = boxes.map((b) => '<tr><td><strong>' + esc(b.label) + '</strong><br><span class="muted">' + esc(b.id) + '</span></td><td>' +
    meters(b.usableLengthM) + ' × ' + meters(b.usableWidthM) + ' × ' + meters(b.usableHeightM) + ' m</td><td>' + formatNumber(b.usableLengthM * b.usableWidthM, 1) +
    ' m²</td><td>' + meters(b.doorWidthM) + ' × ' + meters(b.doorHeightM) + ' m</td><td><span class="badge ' + (b.available ? "" : "off") + '">' +
    (b.available ? "Disponível" : "Indisponível") + '</span></td><td><button class="btn light toggle" data-id="' + esc(b.id) + '">' +
    (b.available ? "Pausar" : "Ativar") + '</button></td></tr>').join("");
  document.querySelectorAll<HTMLButtonElement>(".toggle").forEach((button) => button.addEventListener("click", async () => {
    boxes = boxes.map((b) => b.id === button.dataset.id ? { ...b, available: !b.available } : b);
    await saveBoxes();
  }));
}
function renderHistory(): void {
  const rows = estimates.map((e) => '<tr><td>' + esc(e.estimateId.slice(0, 8)) + '</td><td>' +
    (e.createdAt ? new Date(e.createdAt).toLocaleDateString("pt-BR") : "—") + '</td><td>' + e.items.length + '</td><td>' + formatNumber(e.totalVolumeM3) +
    ' m³</td><td>' + formatNumber(e.estimatedFloorAreaM2) + ' m²</td><td>' +
    esc(e.recommendation?.box.label ?? "Atendimento") + '</td><td>' + esc(statusLabel(e.status)) + '</td></tr>').join("");
  $("#historyRows").innerHTML = rows || '<tr><td colspan="7" class="muted">Nenhuma estimativa registrada.</td></tr>';
}
function renderHome(): void {
  $("#boxCount").textContent = String(boxes.length);
  $("#estimateCount").textContent = String(estimates.length);
  $("#recommendedCount").textContent = String(estimates.filter((e) => e.status === "recommended").length);
  // The API lists estimates newest first.
  const rows = estimates.slice(0, 5).map((e) => '<tr><td>' + esc(e.estimateId.slice(0, 8)) +
    '</td><td>' + (e.createdAt ? new Date(e.createdAt).toLocaleDateString("pt-BR") : "—") + '</td><td>' + formatNumber(e.totalVolumeM3) + ' m³</td><td>' +
    esc(e.recommendation?.box.label ?? "Atendimento") + '</td><td><span class="badge">' + esc(statusLabel(e.status)) + '</span></td></tr>').join("");
  $("#recentRows").innerHTML = rows || '<tr><td colspan="5" class="muted">Nenhuma estimativa por enquanto.</td></tr>';
}
async function saveBoxes(): Promise<void> {
  try {
    await api("/v1/boxes", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ tenantId: TENANT, boxes }) });
    renderBoxes(); renderHome();
  } catch (error) { alert(error instanceof Error ? error.message : "Falha ao salvar boxes"); }
}
$("#boxForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const box = {
    id: String(data.get("id")), label: String(data.get("label")),
    usableLengthM: Number(data.get("length")), usableWidthM: Number(data.get("width")),
    usableHeightM: Number(data.get("height")), doorWidthM: Number(data.get("doorWidth")),
    doorHeightM: Number(data.get("doorHeight")), available: true,
  };
  if (boxes.some((b) => b.id === box.id)) { alert("Já existe um box com esse ID."); return; }
  boxes.push(box); await saveBoxes(); form.reset();
});
document.addEventListener("space-estimate-created", async () => {
  estimates = await api("/v1/estimates?tenantId=" + encodeURIComponent(TENANT));
  renderHome(); renderHistory();
});
function showConnectionStatus(mode?: string, problem?: string): void {
  const banner = $("#connectionStatus");
  banner.className = "callout " + (mode ? "ready" : "error");
  banner.replaceChildren();
  const message = document.createElement("span");
  message.textContent = mode
    ? "API conectada · análise " + (mode === "openai" ? "com IA habilitada" : "demonstrativa")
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
async function init(): Promise<void> {
  const banner = $("#connectionStatus");
  banner.textContent = "Conectando à API...";
  try {
    const [loadedBoxes, loadedEstimates, meta] = await Promise.all([
      api("/v1/boxes?tenantId=" + encodeURIComponent(TENANT)),
      api("/v1/estimates?tenantId=" + encodeURIComponent(TENANT)),
      api("/v1/meta"),
    ]);
    boxes = loadedBoxes;
    estimates = loadedEstimates;
    renderBoxes(); renderHome();
    showConnectionStatus(meta.providerMode);
  } catch (error) {
    showConnectionStatus(undefined, await diagnose(error));
    $("#recentRows").innerHTML = '<tr><td colspan="5">A API não respondeu. Tente reconectar após conferir o ambiente.</td></tr>';
  }
}
init();
