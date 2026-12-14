import type { Organization } from "@/lib/db/schema";
import { listActiveServices } from "@/domain/booking/service";
import { getWeeklyHours } from "@/domain/booking/manage";
import { listCatalog } from "@/domain/orders/service";
import { settingsOf } from "@/domain/booking/settings";

/** What a site template shows from the organization's own data (services, hours, menu). Read-only and public. */
export type SiteData =
  | {
      kind: "booking";
      currency: string;
      services: { id: string; name: string; description: string | null; durationMin: number; priceMinor: number | null }[];
      hours: { weekday: number; opensAt: string; closesAt: string }[];
    }
  | {
      kind: "order";
      currency: string;
      acceptsDelivery: boolean;
      minimumOrderAmount: number;
      categories: { name: string; items: { id: string; name: string; description: string | null; priceMinor: number }[] }[];
    }
  | { kind: "none"; currency: string };

export async function loadSiteData(organization: Organization, agentId: string): Promise<SiteData> {
  const currency = organization.currency;
  if (agentId === "booking_agent") {
    const [services, hours] = await Promise.all([listActiveServices(organization.id), getWeeklyHours(organization.id)]);
    return { kind: "booking", currency, services, hours: hours.map((h) => ({ weekday: h.weekday, opensAt: h.opensAt, closesAt: h.closesAt })) };
  }
  if (agentId === "order_agent") {
    const items = await listCatalog(organization.id);
    const byCategory = new Map<string, SiteDataItems>();
    for (const i of items) {
      const key = i.category?.trim() || "Menu";
      byCategory.set(key, [...(byCategory.get(key) ?? []), { id: i.id, name: i.name, description: i.description, priceMinor: i.priceMinor }]);
    }
    const s = settingsOf(organization);
    return {
      kind: "order",
      currency,
      acceptsDelivery: s.accepts_delivery,
      minimumOrderAmount: s.minimum_order_amount,
      categories: [...byCategory].map(([name, list]) => ({ name, items: list })),
    };
  }
  return { kind: "none", currency };
}
type SiteDataItems = { id: string; name: string; description: string | null; priceMinor: number }[];
