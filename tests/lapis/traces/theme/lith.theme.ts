// theme of the app in this directory: read at compile time, not part of the program; trace does not take it as a case.
import type { Theme } from "@lapisui/core/native-test";

export default {
  colors: {
    brand: { 50: "#eef2ff", 500: "#6366f1", DEFAULT: "#4f46e5" },
    accent: "rgb(244 63 94)",
    background: { light: "#ffffff", dark: "hsl(240 10% 3.9%)" },
    foreground: { light: "#09090b", dark: "#fafafa" },
    "muted-foreground": { light: "hsl(240 3.8% 46.1%)", dark: "hsl(240 5% 64.9%)" },
    border: { light: "#e4e4e7", dark: "#27272a" },
    primary: { light: "#18181b", dark: "#fafafa" },
  },
  spacing: { 18: 72, sidebar: 240 },
  radius: { DEFAULT: 6, card: 10 },
  fontSize: { md: [15, 22] },
  screens: { md: 600 },
} satisfies Theme;
