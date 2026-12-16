// Public customer page: /estimar/ (main operation), /estimar/?empresa=<operação> and, for a filial,
// &unidade=<filial>. No login; the API opens
// a session (HttpOnly cookie) that only sees the estimates created in it.
const $ = (selector: string) => document.querySelector(selector) as HTMLElement;
const MAIN_OPERATION = "demo-tenant";

async function start(): Promise<void> {
  const status = $("#status");
  const params = new URLSearchParams(location.search);
  let tenantId = (params.get("empresa") ?? params.get("operacao") ?? "").trim();
  const unitId = (params.get("unidade") ?? "").trim();
  // The main operation answers at plain /estimar/: show one address only.
  if (tenantId === MAIN_OPERATION) {
    tenantId = "";
    history.replaceState(null, "", location.pathname + location.hash);
  }
  try {
    const response = await fetch("/api/public/v1/sessions", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...(tenantId ? { tenantId } : {}), ...(unitId ? { unitId } : {}) }),
    });
    const data = await response.json().catch(() => ({}));
    if (data.error === "tenant_suspended" && data.tenant) {
      // Online service paused by the company: its name and WhatsApp still help the customer.
      $("#tenantName").textContent = data.tenant.name;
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
    $("#tenantName").textContent = shownName;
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
    $("#start").hidden = false;
  } catch (error) {
    status.className = "callout error";
    status.textContent = error instanceof Error ? error.message : "Não foi possível iniciar o atendimento.";
  }
}
void start();
