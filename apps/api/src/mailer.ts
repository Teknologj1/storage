// E-mails sent by the API through Resend (https://resend.com): quote notices to the team and password reset links.
// Needs RESEND_API_KEY and EMAIL_FROM (an address on a domain verified in Resend). Without them nothing is sent.
import { ENV, isVercel, readEnv } from "./config.js";
import { formatNumber, type EstimateResult } from "@espaco/estimation";

export interface Email { to: string[]; subject: string; text: string; html: string }

const RESEND_URL = "https://api.resend.com/emails";

export function emailConfigured(): boolean {
  return Boolean(readEnv(ENV.resendKey) && readEnv(ENV.emailFrom));
}

/** Sends one e-mail; resolves to false (never throws) when it was not sent, so the request that caused it still succeeds. */
export async function sendEmail(email: Email, log: { warn: (obj: object, msg: string) => void }): Promise<boolean> {
  const key = readEnv(ENV.resendKey);
  const from = readEnv(ENV.emailFrom);
  if (!key || !from || email.to.length === 0) return false;
  try {
    const response = await fetch(RESEND_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: email.to, subject: email.subject, text: email.text, html: email.html }),
      signal: AbortSignal.timeout(8_000),
    });
    if (response.ok) return true;
    // Resend explains the refusal (unverified domain, invalid key...) in `message`; no secret is in it.
    const detail = await response.json().catch(() => ({})) as { name?: string; message?: string };
    log.warn({ status: response.status, name: detail.name, reason: detail.message }, "Resend recusou o e-mail");
  } catch (error) {
    log.warn({ reason: (error as Error).message }, "Falha ao enviar e-mail pelo Resend");
  }
  return false;
}

/**
 * Address of the site used in links sent by e-mail. Never taken from the request's Host header, which anyone can
 * change: a reset link pointing to another site would hand the token over. PUBLIC_APP_URL, else Vercel's production
 * domain; on a local server, the address it listens on.
 */
export function publicAppUrl(): string | undefined {
  const configured = readEnv(ENV.publicAppUrl);
  if (configured) {
    try { return new URL(configured).origin; } catch { return undefined; }
  }
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercel) return "https://" + vercel.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return isVercel ? undefined : `http://localhost:${process.env.PORT ?? "3000"}`;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function layout(title: string, lines: string[], button?: { label: string; url: string }, footer?: string): string {
  return '<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#1c2b22">' +
    '<p style="font-size:18px;font-weight:bold;color:#14532d;margin:0 0 16px">' + escapeHtml(title) + "</p>" +
    lines.map((line) => '<p style="margin:0 0 8px;line-height:1.5">' + escapeHtml(line) + "</p>").join("") +
    (button ? '<p style="margin:20px 0"><a href="' + escapeHtml(button.url) + '" style="background:#14532d;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">' + escapeHtml(button.label) + "</a></p>" : "") +
    (footer ? '<p style="margin:16px 0 0;color:#5b6b61;font-size:13px">' + escapeHtml(footer) + "</p>" : "") +
    "</div>";
}

/** Notice to the team of a new quote request, with the code and the estimate; the contact is in the panel. */
export function quoteNoticeEmail(input: {
  to: string[]; tenantName: string; code: string; customerName: string; whatsapp: string; result: EstimateResult; panelUrl: string | undefined;
}): Email {
  const box = input.result.recommendation?.box.label;
  const lines = [
    "Cliente: " + input.customerName,
    "WhatsApp: +" + input.whatsapp,
    box ? "Box indicado: " + box : "Nenhum box do catálogo comportou tudo: precisa de atendimento.",
    "Itens: " + formatNumber(input.result.totalVolumeM3) + " m³ e " + formatNumber(input.result.estimatedFloorAreaM2) + " m² de piso.",
  ];
  const subject = "Nova cotação " + input.code + " · " + input.tenantName;
  const button = input.panelUrl ? { label: "Abrir no painel", url: input.panelUrl + "/equipe/?cotacao=" + encodeURIComponent(input.code) } : undefined;
  return {
    to: input.to, subject,
    text: [subject, "", ...lines, ...(button ? ["", "Abrir no painel: " + button.url] : [])].join("\n"),
    html: layout(subject, lines, button, "Você recebe este aviso porque está na lista de avisos de cotação da operação (menu Operação)."),
  };
}

/** Link to choose a new password; works once, for an hour. */
export function passwordResetEmail(input: { to: string; url: string; minutes: number }): Email {
  const subject = "Redefinir sua senha do Boxly";
  const lines = [
    "Recebemos um pedido para redefinir a senha da sua conta da área da equipe.",
    `O link vale por ${input.minutes} minutos e só pode ser usado uma vez.`,
  ];
  const footer = "Se não foi você, ignore este e-mail: sua senha continua a mesma.";
  return {
    to: [input.to], subject,
    text: [subject, "", ...lines, "", "Redefinir senha: " + input.url, "", footer].join("\n"),
    html: layout(subject, lines, { label: "Escolher nova senha", url: input.url }, footer),
  };
}
