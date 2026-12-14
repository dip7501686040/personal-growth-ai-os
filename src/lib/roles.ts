export type Role = "admin" | "demo" | "organization" | "none";

/** Admin wins over demo, which wins over organization membership. Pure, so it's unit-tested. */
export function resolveRole(flags: { isAdmin: boolean; isDemo: boolean; hasOrganizations: boolean }): Role {
  if (flags.isAdmin) return "admin";
  if (flags.isDemo) return "demo";
  return flags.hasOrganizations ? "organization" : "none";
}
