import { defineTheme } from "@astryxdesign/core/theme";

// Dark navy page, warm off-white text, one amber accent. No gradients.
export const noctisTheme = defineTheme({
  name: "noctis",
  color: { accent: "#E8A33D", neutralStyle: "warm", contrast: "standard" },
  radius: { base: 4, multiplier: 1 },
  tokens: {
    "--color-background-body": ["#0E1626", "#0E1626"],
    "--color-background-surface": ["#142036", "#142036"],
    "--color-background-card": ["#17253F", "#17253F"],
    "--color-background-muted": ["#1B2B49", "#1B2B49"],
    "--color-text-primary": ["#F3EEE3", "#F3EEE3"],
    "--color-text-secondary": ["#C7C1B4", "#C7C1B4"],
    "--color-border": ["#2A3852", "#2A3852"],
    "--color-border-emphasized": ["#3E4E6C", "#3E4E6C"],
    "--color-accent": ["#E8A33D", "#E8A33D"],
    "--color-on-accent": ["#1A1305", "#1A1305"],
    "--focus-outline-color": "var(--color-accent)",
  },
});
