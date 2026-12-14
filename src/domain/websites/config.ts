import { z } from "zod";

/**
 * What an admin can change on an organization's website. Every agent has one common template; this is the
 * customisation layered on it. Stored in websites.config (jsonb); anything missing or invalid falls back to
 * the defaults, so an old row never breaks a page.
 */

/** Colour presets. `primary` drives buttons and accents (it overrides the app's --primary inside the site). */
export const THEMES = {
  indigo: { label: "Indigo", primary: "oklch(0.457 0.24 277)", soft: "oklch(0.96 0.03 277)" },
  emerald: { label: "Emerald", primary: "oklch(0.52 0.13 160)", soft: "oklch(0.96 0.04 160)" },
  rose: { label: "Rose", primary: "oklch(0.55 0.2 15)", soft: "oklch(0.96 0.03 15)" },
  amber: { label: "Amber", primary: "oklch(0.55 0.14 65)", soft: "oklch(0.97 0.04 85)" },
  slate: { label: "Slate", primary: "oklch(0.37 0.03 255)", soft: "oklch(0.96 0.01 255)" },
} as const;
export type ThemeId = keyof typeof THEMES;
export const THEME_IDS = Object.keys(THEMES) as [ThemeId, ...ThemeId[]];

export const TEMPLATES = {
  classic: "Classic — hero banner, details, chat beside the content",
  minimal: "Minimal — compact header, chat first",
} as const;
export type TemplateId = keyof typeof TEMPLATES;

export const FONTS = { sans: "Sans-serif", serif: "Serif" } as const;
export type FontId = keyof typeof FONTS;

const text = (max: number) => z.string().trim().max(max).default("");

export const websiteConfigSchema = z.object({
  template: z.enum(["classic", "minimal"]).default("classic"),
  theme: z.enum(THEME_IDS).default("indigo"),
  font: z.enum(["sans", "serif"]).default("sans"),
  /** Empty = the organization's name. */
  siteName: text(80),
  /** Empty = the agent's default line (see DEFAULT_COPY). */
  tagline: text(140),
  about: text(600),
  phone: text(40),
  email: text(120),
  address: text(200),
});
export type WebsiteConfig = z.infer<typeof websiteConfigSchema>;

export function parseWebsiteConfig(raw: unknown): WebsiteConfig {
  const parsed = websiteConfigSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : websiteConfigSchema.parse({});
}

/** Default words per agent, used until the admin writes their own. */
export const DEFAULT_COPY: Record<string, { tagline: string; cta: string }> = {
  booking_agent: { tagline: "Book your appointment online — anytime.", cta: "Book an appointment" },
  order_agent: { tagline: "Order online for pickup or delivery.", cta: "Place an order" },
};

export function copyFor(agentId: string) {
  return DEFAULT_COPY[agentId] ?? { tagline: "Chat with us.", cta: "Chat with us" };
}

/** Form values (FormData strings) → a valid config; throws a readable error on bad input. */
export const websiteConfigFormSchema = websiteConfigSchema.extend({
  email: z.union([z.literal(""), z.email("Enter a valid contact email.")]).default(""),
});
