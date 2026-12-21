import { useColorScheme } from "react-native";
import type { TableState } from "@servision/domain";

/**
 * Design tokens, ported from the waiter and owner design prototypes
 * (light and dark palettes). Fonts are the system fonts for now; the prototypes' Bricolage
 * Grotesque / Figtree are not bundled in this slice.
 */

export interface Palette {
  paper: string;
  surface: string;
  surface2: string;
  line: string;
  ink: string;
  muted: string;
  brand: string;
  brandInk: string;
  ok: string;
  warn: string;
  crit: string;
  critInk: string;
  /** Text on a solid `crit` background (badges). */
  onCrit: string;
  warnInk: string;
  okInk: string;
  /** Alpha suffix (hex) for tinting a state colour over the surface. */
  tint: string;
  state: Record<TableState, string>;
}

export const light: Palette = {
  paper: "#F5F7FA",
  surface: "#FFFFFF",
  surface2: "#EEF1F6",
  line: "#D9DEE7",
  ink: "#121826",
  muted: "#5B6475",
  brand: "#2F4BB8",
  brandInk: "#FFFFFF",
  ok: "#2E9E6B",
  warn: "#D99A00",
  crit: "#D9442B",
  critInk: "#B3311B",
  onCrit: "#FFFFFF",
  warnInk: "#8A5F00",
  okInk: "#1E7550",
  tint: "24",
  state: {
    free: "#2E9E6B",
    seated: "#D99A00",
    attended: "#1C93A0",
    ordered: "#6C5BD3",
    bill_requested: "#D9442B",
    away: "#7D879A",
    needs_clearing: "#9A6A3A",
  },
};

export const dark: Palette = {
  paper: "#0D1118",
  surface: "#151B26",
  surface2: "#1C2432",
  line: "#2A3344",
  ink: "#E8ECF3",
  muted: "#9AA4B6",
  brand: "#7D93F0",
  brandInk: "#0D1118",
  ok: "#47C28A",
  warn: "#F2B530",
  crit: "#F0684F",
  critInk: "#F48A75",
  onCrit: "#0D1118",
  warnInk: "#F2B530",
  okInk: "#5FD39C",
  tint: "36",
  state: {
    free: "#47C28A",
    seated: "#F2B530",
    attended: "#3BB8C4",
    ordered: "#9486F0",
    bill_requested: "#F0684F",
    away: "#9AA3B5",
    needs_clearing: "#C08A55",
  },
};

export function usePalette(): Palette {
  return useColorScheme() === "dark" ? dark : light;
}

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;
export const radius = { sm: 10, md: 14, lg: 18, pill: 999 } as const;

/** Type scale (prototype: display 700 for headings, 1.2rem card titles, 0.8rem meta). */
export const type = {
  title: { fontSize: 22, fontWeight: "700" as const },
  cardTitle: { fontSize: 24, fontWeight: "700" as const },
  body: { fontSize: 16 },
  button: { fontSize: 17, fontWeight: "700" as const },
  meta: { fontSize: 13 },
  badge: { fontSize: 12, fontWeight: "800" as const },
};

/** Minimum touch target, as in the prototypes (48 px and up). */
export const touch = 48;

/** A state colour tinted over the surface: the colour with a low alpha. */
export function tinted(color: string, p: Palette): string {
  return color + p.tint;
}
