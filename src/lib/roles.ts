export type Role = "admin" | "demo" | "shop" | "none";

/** Admin wins over demo, which wins over shop membership. Pure, so it's unit-tested. */
export function resolveRole(flags: { isAdmin: boolean; isDemo: boolean; hasShops: boolean }): Role {
  if (flags.isAdmin) return "admin";
  if (flags.isDemo) return "demo";
  return flags.hasShops ? "shop" : "none";
}
