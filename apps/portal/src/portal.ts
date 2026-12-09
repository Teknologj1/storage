import { boxFloorAreaM2, boxVolumeM3, formatNumber, statusLabel } from "@espaco/estimation";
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
  if (error instanceof ApiError && error.code === "password_change_required") { requirePasswordChange(); return; }
  alert(error instanceof Error ? error.message : fallback);
}

function go(view: string): void {
  // Someone who signed in with a temporary password only sees Minha conta until they choose their own.
  if (document.body.classList.contains("must-change")) view = "account";
  if (view === "team" && !document.body.classList.contains("is-owner")) view = "home";
  document.querySelectorAll(".view").forEach((el) => el.classList.toggle("active", el.id === view));
  document.querySelectorAll("[data-view]").forEach((el) => el.classList.toggle("active", el.getAttribute("data-view") === view));
  const names: Record<string, string> = { home: "Visão geral", estimate: "Estimar para um cliente", boxes: "Catálogo de boxes", history: "Histórico", team: "Equipe", account: "Minha conta" };
  $("#crumb").textContent = names[view] ?? "Boxly";
  document.title = (names[view] ? names[view] + " · " : "") + "Boxly";
  if (view === "boxes") renderBoxes();
  if (view === "history") renderHistory();
  if (view === "team") void loadTeam();
  if (view === "account") ($("#passwordMsg") as HTMLElement).hidden = true;
}
document.querySelectorAll<HTMLElement>("[data-view]").forEach((el) => el.addEventListener("click", () => go(el.dataset.view!)));
document.querySelectorAll<HTMLElement>("[data-go]").forEach((el) => el.addEventListener("click", () => go(el.dataset.go!)));

function renderBoxes(): void {
  $("#boxCount").textContent = String(boxes.length);
  $("#boxRows").innerHTML = boxes.map((b) => '<tr><td><strong>' + esc(b.label) + '</strong><br><span class="muted">' + esc(b.id) + '</span></td><td>' +
    meters(b.usableLengthM) + ' × ' + meters(b.usableWidthM) + ' × ' + meters(b.usableHeightM) + ' m</td><td>' + formatNumber(boxFloorAreaM2(b), 1) +
    ' m²</td><td>' + formatNumber(boxVolumeM3(b), 1) + ' m³</td><td>' + meters(b.doorWidthM) + ' × ' + meters(b.doorHeightM) + ' m</td><td><span class="badge ' + (b.available ? "" : "off") + '">' +
    (b.available ? "Disponível" : "Indisponível") + '</span></td><td><button class="btn light toggle" data-id="' + esc(b.id) + '">' +
    (b.available ? "Pausar" : "Ativar") + '</button></td></tr>').join("");
  document.querySelectorAll<HTMLButtonElement>(".toggle").forEach((button) => button.addEventListener("click", async () => {
    boxes = boxes.map((b) => b.id === button.dataset.id ? { ...b, available: !b.available } : b);
    await saveBoxes();
  }));
}
/** Recommended box with its usable floor area and volume. */
function boxCell(e: any): string {
  const box = e.recommendation?.box;
  if (!box) return "Atendimento";
  return '<strong>' + esc(box.label) + '</strong><small>' + formatNumber(boxFloorAreaM2(box), 1) + ' m² · ' + formatNumber(boxVolumeM3(box), 1) + ' m³</small>';
}
function renderHistory(): void {
  const rows = estimates.map((e) => '<tr><td>' + esc(e.estimateId.slice(0, 8)) + '</td><td>' +
    (e.createdAt ? new Date(e.createdAt).toLocaleDateString("pt-BR") : "—") + '</td><td>' + e.items.length + '</td><td>' + formatNumber(e.estimatedFloorAreaM2) +
    ' m²</td><td>' + formatNumber(e.totalVolumeM3) + ' m³</td><td>' + boxCell(e) + '</td><td>' + esc(statusLabel(e.status)) + '</td></tr>').join("");
  $("#historyRows").innerHTML = rows || '<tr><td colspan="7" class="muted">Nenhuma estimativa registrada.</td></tr>';
}
function renderHome(): void {
  $("#boxCount").textContent = String(boxes.length);
  $("#estimateCount").textContent = String(estimates.length);
  $("#recommendedCount").textContent = String(estimates.filter((e) => e.status === "recommended").length);
  // The API lists estimates newest first.
  const rows = estimates.slice(0, 5).map((e) => '<tr><td>' + esc(e.estimateId.slice(0, 8)) +
    '</td><td>' + (e.createdAt ? new Date(e.createdAt).toLocaleDateString("pt-BR") : "—") + '</td><td>' + formatNumber(e.estimatedFloorAreaM2) + ' m² · ' +
    formatNumber(e.totalVolumeM3) + ' m³</td><td>' + boxCell(e) + '</td><td><span class="badge">' + esc(statusLabel(e.status)) + '</span></td></tr>').join("");
  $("#recentRows").innerHTML = rows || '<tr><td colspan="5" class="muted">Nenhuma estimativa por enquanto.</td></tr>';
}
async function saveBoxes(): Promise<void> {
  try {
    await api("/v1/boxes", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ tenantId, boxes }) });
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
  $("#boxPreview").textContent = "Área e volume aparecem aqui.";
});
document.addEventListener("space-estimate-created", async () => {
  try {
    estimates = await api("/v1/estimates");
    renderHome(); renderHistory();
  } catch (error) { handleFailure(error, "Falha ao atualizar o histórico"); }
});

// ---------------------------------------------------------------------------
// Session
interface SessionInfo { user: { email: string; mustChangePassword?: boolean }; tenant: { id: string; name: string; role: string; customerPath?: string } }
let current: SessionInfo | undefined;

function showLogin(message?: string): void {
  tenantId = "";
  current = undefined;
  document.body.classList.add("signed-out");
  document.body.classList.remove("is-owner", "must-change");
  // A temporary password shown in Equipe must not stay on screen for the next person.
  $("#teamResult").hidden = true;
  ($("#teamMessage") as HTMLTextAreaElement).value = "";
  const error = $("#loginError");
  error.hidden = !message;
  error.textContent = message ?? "";
  document.title = "Área da equipe · Boxly";
  ($("#loginEmail") as HTMLInputElement).focus();
}
function applySession(session: SessionInfo): void {
  current = session;
  tenantId = session.tenant.id;
  document.body.classList.remove("signed-out");
  document.body.classList.toggle("is-owner", session.tenant.role === "owner");
  document.body.classList.toggle("must-change", session.user.mustChangePassword === true);
  $("#who").textContent = session.user.email;
  $("#accountEmail").textContent = session.user.email;
  $("#tenantName").textContent = session.tenant.name;
  document.querySelector("space-estimator")?.setAttribute("tenant-id", tenantId);
  const link = location.origin + (session.tenant.customerPath ?? "/estimar/?empresa=" + encodeURIComponent(tenantId));
  ($("#customerLink") as HTMLInputElement).value = link;
  $("#openLink").setAttribute("href", link);
  $("#customerNav").setAttribute("href", link);
  $("#estimateCustomerLink").setAttribute("href", link);
  $("#estimateCustomerLink").textContent = link.replace(/^https?:\/\//, "");
  go(session.user.mustChangePassword ? "account" : "home");
}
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
interface TeamMember { email: string; role: "owner" | "operator"; createdAt?: string; you: boolean; protected: boolean }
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
    $("#teamRows").innerHTML = '<tr><td colspan="4">' + esc(error instanceof Error ? error.message : "Não foi possível carregar a equipe.") + '</td></tr>';
  }
}
function renderTeam(members: TeamMember[]): void {
  $("#teamRows").innerHTML = members.map((m) => {
    const actions = m.you ? '<span class="muted">Você</span>'
      : m.protected ? '<span class="muted">Definido na Vercel</span>'
      : '<div class="rowactions"><button class="btn light" data-act="role" data-email="' + esc(m.email) + '" data-role="' + (m.role === "owner" ? "operator" : "owner") + '">' +
        (m.role === "owner" ? "Tornar operador" : "Tornar dono") + '</button><button class="btn light" data-act="reset" data-email="' + esc(m.email) +
        '">Nova senha</button><button class="btn danger" data-act="remove" data-email="' + esc(m.email) + '">Remover</button></div>';
    return '<tr><td><strong>' + esc(m.email) + '</strong></td><td><span class="badge ' + (m.role === "owner" ? "" : "off") + '">' + roleName(m.role) +
      '</span></td><td>' + (m.createdAt ? new Date(m.createdAt).toLocaleDateString("pt-BR") : "—") + '</td><td>' + actions + '</td></tr>';
  }).join("") || '<tr><td colspan="4" class="muted">Ninguém na equipe ainda.</td></tr>';
  document.querySelectorAll<HTMLButtonElement>("#teamRows [data-act]").forEach((button) => button.addEventListener("click", () => void teamAction(button)));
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
  const button = form.querySelector("button") as HTMLButtonElement;
  formMessage("#teamError", "");
  button.disabled = true;
  try {
    const result = await api("/v1/team", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, role }) });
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

async function init(): Promise<void> {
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
