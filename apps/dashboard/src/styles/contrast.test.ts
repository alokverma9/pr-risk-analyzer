import { describe, expect, it } from "vitest";

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return [r, g, b];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function blendRgbaOverHex(fgHex: string, alpha: number, bgHex: string): string {
  const [fr, fg, fb] = hexToRgb(fgHex);
  const [br, bg, bb] = hexToRgb(bgHex);
  const r = Math.round(fr * alpha + br * (1 - alpha));
  const g = Math.round(fg * alpha + bg * (1 - alpha));
  const b = Math.round(fb * alpha + bb * (1 - alpha));
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

describe("DESIGN_SYSTEM.md WCAG 2.2 AA contrast verification", () => {
  it("verifies all dark theme text and UI pairings meet >= 4.5:1 (text) and >= 3:1 (focus)", () => {
    const dark = {
      bg: "#0B0F14",
      surface: "#121821",
      surfaceRaised: "#18202B",
      text: "#E6EAF0",
      textMuted: "#9AA6B8",
      primary: "#4F46E5",
      primaryFg: "#FFFFFF",
      link: "#A5B4FC",
      focus: "#93C5FD",
    };

    expect(contrastRatio(dark.text, dark.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark.text, dark.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark.text, dark.surfaceRaised)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark.textMuted, dark.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark.textMuted, dark.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark.primaryFg, dark.primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark.link, dark.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark.link, dark.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(dark.focus, dark.bg)).toBeGreaterThanOrEqual(3.0);

    // Risk badges on tinted dark background over surface
    expect(
      contrastRatio("#34D399", blendRgbaOverHex("#34D399", 0.1, dark.surface)),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio("#FBBF24", blendRgbaOverHex("#FBBF24", 0.1, dark.surface)),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio("#FB923C", blendRgbaOverHex("#FB923C", 0.1, dark.surface)),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio("#F87171", blendRgbaOverHex("#F87171", 0.1, dark.surface)),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("verifies all light theme text and UI pairings meet >= 4.5:1 (text) and >= 3:1 (focus)", () => {
    const light = {
      bg: "#F7F8FA",
      surface: "#FFFFFF",
      surfaceRaised: "#F1F3F7",
      text: "#0F172A",
      textMuted: "#475569",
      primary: "#4F46E5",
      primaryFg: "#FFFFFF",
      link: "#4338CA",
      focus: "#1D4ED8",
    };

    expect(contrastRatio(light.text, light.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.text, light.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.text, light.surfaceRaised)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.textMuted, light.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.textMuted, light.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.primaryFg, light.primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.link, light.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.link, light.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light.focus, light.bg)).toBeGreaterThanOrEqual(3.0);

    // Risk badges on tinted light backgrounds
    expect(contrastRatio("#047857", "#ECFDF5")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#B45309", "#FFFBEB")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#C2410C", "#FFF7ED")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#B91C1C", "#FEF2F2")).toBeGreaterThanOrEqual(4.5);
  });
});
