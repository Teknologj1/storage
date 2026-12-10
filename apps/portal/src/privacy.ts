// Privacy policy (/privacidade/ or /privacidade/?empresa=<operação>). The company data comes from the Operação
// menu of the team panel. Blank fields fall back to the operation's name and WhatsApp, and if the API cannot be
// reached the page keeps its generic text: it never shows empty placeholders.
interface PrivacyInfo { name: string; legalName: string | null; cnpj: string | null; privacyEmail: string | null; whatsapp: string | null }

/** 5511940028922 → (11) 94002-8922; other countries keep +digits. */
function phone(digits: string): string {
  const match = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(digits);
  return match ? "(" + match[1] + ") " + match[2] + "-" + match[3] : "+" + digits;
}

function link(href: string, text: string, external: boolean): HTMLAnchorElement {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.textContent = text;
  if (external) { anchor.target = "_blank"; anchor.rel = "noopener"; }
  return anchor;
}

/** "escreva para x@y.com" or "fale com a equipe pelo WhatsApp (11) ...", or null to keep the generic text. */
function contact(info: PrivacyInfo): Array<string | Node> | null {
  if (info.privacyEmail) return ["escreva para ", link("mailto:" + info.privacyEmail, info.privacyEmail, false)];
  if (info.whatsapp) return ["fale com a equipe pelo WhatsApp ", link("https://wa.me/" + info.whatsapp, phone(info.whatsapp), true)];
  return null;
}

async function fill(): Promise<void> {
  const empresa = new URLSearchParams(location.search).get("empresa")?.trim() ?? "";
  if (empresa) document.getElementById("backLink")?.setAttribute("href", "/estimar/?empresa=" + encodeURIComponent(empresa));
  let info: PrivacyInfo;
  try {
    const response = await fetch("/api/public/v1/privacy" + (empresa ? "?empresa=" + encodeURIComponent(empresa) : ""));
    if (!response.ok) return;
    info = await response.json() as PrivacyInfo;
  } catch {
    return;
  }
  const name = info.legalName ?? info.name;
  if (name) document.getElementById("controllerName")!.textContent = name;
  document.getElementById("controllerId")!.textContent = info.cnpj ? ", CNPJ " + info.cnpj : "";
  const parts = contact(info);
  if (parts) for (const span of document.querySelectorAll("[data-contact]")) span.replaceChildren(...parts.map((part) => typeof part === "string" ? part : part.cloneNode(true)));
}
void fill();
