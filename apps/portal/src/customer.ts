// Public customer page: /estimar/ (main operation), /estimar/?empresa=<operação> and, for a filial,
// &unidade=<filial>. No login; the API opens
// a session (HttpOnly cookie) that only sees the estimates created in it.
import { applyBrand, type Brand } from "./brand.js";

const $ = (selector: string) => document.querySelector(selector) as HTMLElement;
const MAIN_OPERATION = "demo-tenant";

// Inside another company's site (embed.js or an iframe), browsers block our cookie (Safari always, Chrome more and
// more). There the session token stays in this page's memory and goes in a header to our own /api/public routes.
const framed = (() => { try { return window.self !== window.top; } catch { return true; } })();
const EMBED = framed || new URLSearchParams(location.search).get("embed") === "1";
let sessionToken = "";
if (EMBED) {
  document.body.classList.add("embed");
  document.querySelector("space-estimator")?.setAttribute("inline", "");
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (!sessionToken || url.origin !== location.origin || !url.pathname.startsWith("/api/public/")) return nativeFetch(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("x-customer-session", sessionToken);
    return nativeFetch(input, { ...init, headers });
  };
  // The site around us sizes the frame to the page (embed.js listens to this message).
  const report = () => parent.postMessage({ type: "boxly:height", height: Math.ceil(document.body.getBoundingClientRect().height) }, "*");
  new ResizeObserver(report).observe(document.body);
  addEventListener("load", report);
  // Links to our own pages open in a new tab, not inside the company's site.
  document.addEventListener("click", (event) => {
    const link = (event.target as Element).closest?.("a");
    if (link && link.href && !link.target) link.target = "_blank";
  });
}

/** Company look: its color, logo and name in the header and its welcome line; Boxly stays in a small footer. */
function showCompany(name: string, brand: Brand | undefined): void {
  applyBrand(document.documentElement, brand?.color);
  const mark = $("#brandMark");
  if (brand?.logoUrl) {
    const img = document.createElement("img");
    img.className = "companylogo";
    img.src = brand.logoUrl;
    img.alt = name;
    mark.replaceWith(img);
    $("#brandName").hidden = true;
  } else {
    mark.textContent = name.trim().charAt(0).toUpperCase() || "B";
    mark.classList.add("initial");
    $("#brandName").textContent = name;
  }
  $("#brand").removeAttribute("href");
  $("#headright").hidden = true;
  $("#poweredby").hidden = false;
  if (brand?.welcome) {
    $("#welcome").textContent = brand.welcome;
    $("#welcome").hidden = false;
  }
}

// ---------------------------------------------------------------------------
// Units of a network: name and address to choose from; the session keeps the choice for the estimates.
interface PublicUnit { id: string; name: string; kind: "matriz" | "filial"; address?: string | null }
let units: PublicUnit[] = [];
let company = "";
let unitId = "";
function setUnit(unit: PublicUnit): void {
  unitId = unit.id;
  const estimator = document.querySelector("space-estimator")!;
  estimator.setAttribute("customer-unit", unit.id);
  estimator.setAttribute("customer-unit-name", unit.name);
  if (units.length > 1) {
    $("#unitLineName").textContent = unit.name + (unit.address ? " · " + unit.address : "");
    $("#unitLine").hidden = false;
    $("#tenantName").textContent = company + " – " + unit.name;
  }
}
function showUnitChoice(): void {
  const list = $("#unitList");
  list.replaceChildren(...units.map((unit) => {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "unitopt";
    option.setAttribute("role", "radio");
    option.setAttribute("aria-checked", String($("#unitLine").hidden === false && unit.id === unitId));
    const name = document.createElement("b");
    name.textContent = unit.name;
    option.append(name);
    if (unit.address) {
      const address = document.createElement("span");
      address.textContent = unit.address;
      option.append(address);
    }
    option.addEventListener("click", () => void chooseUnit(unit, option));
    return option;
  }));
  $("#unitMsg").hidden = true;
  $("#unitLine").hidden = true;
  $("#unitChoice").hidden = false;
  if ($("#start").hidden) return;
  // Changing the unit later: the next estimate uses the new one.
  $("#start").hidden = true;
}
async function chooseUnit(unit: PublicUnit, option: HTMLElement): Promise<void> {
  document.querySelectorAll(".unitopt").forEach((el) => el.setAttribute("aria-checked", String(el === option)));
  try {
    const response = await fetch("/api/public/v1/sessions/unit", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ unitId: unit.id }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message ?? "Não foi possível escolher a unidade.");
    setUnit(data.unit ?? unit);
    $("#unitChoice").hidden = true;
    $("#start").hidden = false;
  } catch (error) {
    $("#unitMsg").textContent = error instanceof Error ? error.message : "Não foi possível escolher a unidade.";
    $("#unitMsg").hidden = false;
  }
}
$("#unitChange").addEventListener("click", showUnitChoice);

async function start(): Promise<void> {
  const status = $("#status");
  const params = new URLSearchParams(location.search);
  let tenantId = (params.get("empresa") ?? params.get("operacao") ?? "").trim();
  const linkUnit = (params.get("unidade") ?? "").trim();
  // The main operation answers at plain /estimar/: show one address only.
  if (tenantId === MAIN_OPERATION) {
    tenantId = "";
    params.delete("empresa");
    params.delete("operacao");
    const rest = params.toString();
    history.replaceState(null, "", location.pathname + (rest ? "?" + rest : "") + location.hash);
  }
  try {
    const response = await fetch("/api/public/v1/sessions", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...(tenantId ? { tenantId } : {}), ...(linkUnit ? { unitId: linkUnit } : {}), ...(EMBED ? { embed: true } : {}) }),
    });
    const data = await response.json().catch(() => ({}));
    if (data.error === "tenant_suspended" && data.tenant) {
      // Online service paused by the company: its name and WhatsApp still help the customer.
      $("#tenantName").textContent = data.tenant.name;
      showCompany(data.tenant.name, data.tenant.brand);
      status.className = "callout error";
      status.textContent = data.message;
      const digits = String(data.tenant.whatsapp ?? "").replace(/\D/g, "");
      if (digits) {
        const link = document.createElement("a");
        link.href = "https://wa.me/" + digits;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = "Falar com " + data.tenant.name + " no WhatsApp";
        status.append(document.createElement("br"), link);
      }
      return;
    }
    if (!response.ok) throw new Error(data.message ?? "Não foi possível iniciar o atendimento (HTTP " + response.status + ").");
    // A filial shows its name with the company's.
    const shownName = data.unit?.kind === "filial" ? data.tenant.name + " – " + data.unit.name : data.tenant.name;
    company = data.tenant.name;
    if (typeof data.sessionToken === "string") sessionToken = data.sessionToken;
    $("#tenantName").textContent = shownName;
    // The main operation (Boxly's own demo) keeps the Boxly header.
    if (tenantId || data.tenant.brand?.logoUrl || data.tenant.brand?.color) showCompany(shownName, data.tenant.brand);
    document.title = "Estimar espaço · " + shownName + " · Boxly";
    const estimator = document.querySelector("space-estimator")!;
    estimator.setAttribute("tenant-id", data.tenant.id);
    // Another operation's page links to that operation's privacy policy.
    if (tenantId) {
      const privacyPath = "/privacidade/?empresa=" + encodeURIComponent(tenantId);
      estimator.setAttribute("privacy-url", privacyPath);
      for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href="/privacidade/"]')) link.href = privacyPath;
    }
    status.hidden = true;
    units = Array.isArray(data.units) ? data.units : [];
    setUnit(data.unit);
    // A network: one link for the company, and the customer picks the unit here (a unit's own link comes with it chosen).
    if (units.length > 1 && !data.unitChosen) showUnitChoice();
    else $("#start").hidden = false;
  } catch (error) {
    status.className = "callout error";
    status.textContent = error instanceof Error ? error.message : "Não foi possível iniciar o atendimento.";
  }
}
void start();
