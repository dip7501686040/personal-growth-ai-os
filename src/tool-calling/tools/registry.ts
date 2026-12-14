import {
  cancelBookingTool,
  checkAvailability,
  createBookingTool,
  getOrganizationInfo,
  listServices,
  lookupBookingTool,
  rescheduleBookingTool,
} from "./booking";
import { cancelOrderTool, listCatalogTool, lookupOrderTool, placeOrderTool, priceOrderTool } from "./orders";
import type { ToolDef } from "./types";

const ALL: ToolDef<never>[] = [
  getOrganizationInfo,
  listServices,
  checkAvailability,
  createBookingTool,
  lookupBookingTool,
  rescheduleBookingTool,
  cancelBookingTool,
  listCatalogTool,
  priceOrderTool,
  placeOrderTool,
  lookupOrderTool,
  cancelOrderTool,
] as unknown as ToolDef<never>[];

const byName = new Map(ALL.map((t) => [t.name, t as unknown as ToolDef]));

/** Tools an agent may call are named in its YAML; anything else resolves to undefined. */
export function getTool(name: string): ToolDef | undefined {
  return byName.get(name);
}

export function listToolNames(): string[] {
  return [...byName.keys()];
}
