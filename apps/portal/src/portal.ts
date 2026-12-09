import { formatNumber, statusLabel } from "@espaco/estimation";
const API = "/api";
const $ = (selector: string) => document.querySelector(selector) as HTMLElement;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
let boxes: any[] = [];
let estimates: any[] = [];
/** Operation of the signed-in operator; the API checks it against the login. */
let tenantId = "";
/** Box measures without forced decimals: 1,5 · 2 · 2,5. */
const meters = (value: number) => Number(value).toLocaleString("pt-BR", { maximumFractionDigits: 2 });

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
  alert(error instanceof Error ? error.message : fallback);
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
    await api("/v1/boxes", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ tenantId, boxes }) });
    renderBoxes(); renderHome();
  } catch (error) { handleFailure(error, "Falha ao salvar boxes"); }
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
  try {
    estimates = await api("/v1/estimates");
    renderHome(); renderHistory();
  } catch (error) { handleFailure(error, "Falha ao atualizar o histórico"); }
});

// ---------------------------------------------------------------------------
// Session
interface SessionInfo { user: { email: string }; tenant: { id: string; name: string; role: string; customerPath?: string } }

function showLogin(message?: string): void {
  tenantId = "";
  document.body.classList.add("signed-out");
  const error = $("#loginError");
  error.hidden = !message;
  error.textContent = message ?? "";
  document.title = "Início · Boxly";
  // The landing page shows the customer option first; jump to the form only when asked or after an error.
  if (message || location.hash === "#entrar") ($("#loginEmail") as HTMLInputElement).focus();
}
window.addEventListener("hashchange", () => {
  if (location.hash === "#entrar" && document.body.classList.contains("signed-out")) ($("#loginEmail") as HTMLInputElement).focus();
});
function applySession(session: SessionInfo): void {
  tenantId = session.tenant.id;
  document.body.classList.remove("signed-out");
  $("#who").textContent = session.user.email;
  $("#tenantName").textContent = session.tenant.name;
  document.querySelector("space-estimator")?.setAttribute("tenant-id", tenantId);
  const link = location.origin + (session.tenant.customerPath ?? "/estimar/?empresa=" + encodeURIComponent(tenantId));
  ($("#customerLink") as HTMLInputElement).value = link;
  $("#openLink").setAttribute("href", link);
  $("#customerNav").setAttribute("href", link);
  if (location.hash === "#entrar") history.replaceState(null, "", location.pathname);
  go("home");
}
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
    await loadData();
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
$("#copyLink").addEventListener("click", async () => {
  const input = $("#customerLink") as HTMLInputElement;
  try { await navigator.clipboard.writeText(input.value); }
  catch { input.select(); document.execCommand("copy"); }
  $("#copyLink").textContent = "Copiado";
  setTimeout(() => { $("#copyLink").textContent = "Copiar link"; }, 2000);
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
async function loadData(): Promise<void> {
  $("#connectionStatus").textContent = "Carregando dados da operação...";
  try {
    const [loadedBoxes, loadedEstimates, meta] = await Promise.all([api("/v1/boxes"), api("/v1/estimates"), api("/v1/meta")]);
    boxes = loadedBoxes;
    estimates = loadedEstimates;
    renderBoxes(); renderHome();
    showConnectionStatus(meta.providerMode);
    $("#modeNote").textContent = meta.providerMode === "openai"
      ? "Modo atual: as fotos são analisadas por IA (OpenAI). O resultado é uma estimativa visual e deve ser revisado com o cliente."
      : "Modo atual: o fluxo aceita fotos, mas o adaptador de visão ainda devolve inventário demonstrativo. Nenhuma foto é enviada para um sistema externo.";
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { showLogin(error.message); return; }
    showConnectionStatus(undefined, await diagnose(error));
    $("#recentRows").innerHTML = '<tr><td colspan="5">A API não respondeu. Tente reconectar após conferir o ambiente.</td></tr>';
  }
}
async function init(): Promise<void> {
  try {
    applySession(await api("/v1/auth/session"));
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
