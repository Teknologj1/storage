// Company appearance (Operação → Aparência): one main color, from which the pages derive readable variants.
// Any color works: text on white is darkened until it reads well, and text on the color is white or dark.

export interface Brand { color: string | null; welcome: string | null; logoUrl: string | null }

const rgbOf = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const hexOf = (rgb: number[]) => "#" + rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0")).join("");
const mix = (rgb: number[], to: number, share: number) => rgb.map((c) => c + (to - c) * share);
function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: number[], b: number[]) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number]; return (x + 0.05) / (y + 0.05); };
const WHITE = [255, 255, 255];
const INK = [24, 34, 31];

/** CSS variables for a brand color: --brand (backgrounds), --brand-on (text on it), --brand-text (text and lines on white), --brand-dark (hover), --brand-soft (light tint). */
export function brandVariables(color: string | null | undefined): Record<string, string> {
  if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return {};
  const rgb = rgbOf(color);
  let text: number[] = rgb;
  for (let share = 0.05; contrast(text, WHITE) < 4.5 && share <= 1; share += 0.05) text = mix(rgb, 0, share);
  return {
    "--brand": hexOf(rgb),
    "--brand-on": contrast(WHITE, rgb) >= contrast(INK, rgb) ? "#ffffff" : hexOf(INK),
    "--brand-text": hexOf(text),
    "--brand-dark": hexOf(mix(rgb, 0, 0.2)),
    "--brand-soft": hexOf(mix(rgb, 255, 0.9)),
  };
}
export function applyBrand(element: HTMLElement, color: string | null | undefined): void {
  for (const name of ["--brand", "--brand-on", "--brand-text", "--brand-dark", "--brand-soft"]) element.style.removeProperty(name);
  for (const [name, value] of Object.entries(brandVariables(color))) element.style.setProperty(name, value);
}
