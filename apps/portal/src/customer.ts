// Public customer page: /estimar/?empresa=<operação>. No login; the API opens a session (HttpOnly cookie)
// that only sees the estimates created in it.
const $ = (selector: string) => document.querySelector(selector) as HTMLElement;

async function start(): Promise<void> {
  const status = $("#status");
  const params = new URLSearchParams(location.search);
  const tenantId = (params.get("empresa") ?? params.get("operacao") ?? "").trim();
  if (!tenantId) {
    status.className = "callout error";
    status.textContent = "Link incompleto. Peça ao self storage o link de atendimento.";
    return;
  }
  try {
    const response = await fetch("/api/public/v1/sessions", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tenantId }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message ?? "Não foi possível iniciar o atendimento (HTTP " + response.status + ").");
    $("#tenantName").textContent = data.tenant.name;
    document.title = "Estimar espaço · " + data.tenant.name + " · Boxly";
    const estimator = document.querySelector("space-estimator")!;
    estimator.setAttribute("tenant-id", data.tenant.id);
    status.hidden = true;
    $("#start").hidden = false;
  } catch (error) {
    status.className = "callout error";
    status.textContent = error instanceof Error ? error.message : "Não foi possível iniciar o atendimento.";
  }
}
void start();
