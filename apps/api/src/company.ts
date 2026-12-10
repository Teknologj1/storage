// Company data shown in the privacy policy (Operação menu): legal name, CNPJ and the privacy contact e-mail.

/** Value of one CNPJ character in the check-digit sum: digits count as 0-9, letters as their ASCII code minus 48. */
const cnpjValue = (char: string) => char.charCodeAt(0) - 48;

function cnpjCheckDigit(base: string): number {
  // Weights run 2..9 from the right, then start again at 2.
  let sum = 0;
  for (let i = 0; i < base.length; i++) sum += cnpjValue(base[base.length - 1 - i]!) * (2 + (i % 8));
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

/**
 * Validates a CNPJ and returns it formatted as XX.XXX.XXX/XXXX-XX, or undefined if it is invalid.
 * Accepts the numeric CNPJ and the alphanumeric one issued since July 2026 (12 letters or digits, then 2 check digits).
 */
export function formatCnpj(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 40) return undefined;
  const raw = value.replace(/[\s./-]/g, "").toUpperCase();
  if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(raw) || /^(.)\1{13}$/.test(raw)) return undefined;
  const first = cnpjCheckDigit(raw.slice(0, 12));
  const second = cnpjCheckDigit(raw.slice(0, 12) + first);
  if (raw.slice(12) !== `${first}${second}`) return undefined;
  return `${raw.slice(0, 2)}.${raw.slice(2, 5)}.${raw.slice(5, 8)}/${raw.slice(8, 12)}-${raw.slice(12)}`;
}
