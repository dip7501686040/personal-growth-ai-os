export type NavItem = {
  href: string;
  label: string;
  /** Phase that fills this page with real functionality. */
  phase: string;
  /** Only shown to the platform admin (never the demo account). */
  adminOnly?: boolean;
  /** Submenu. The parent has no page of its own; it opens its first visible child. */
  children?: NavItem[];
  /** When only one child is visible to the user (the demo account), show that child flat under this label. */
  soloLabel?: string;
};

/** Menu items visible to a user. A group left with one child collapses into that child. */
export function visibleNav(items: NavItem[], isAdmin: boolean): NavItem[] {
  return items.flatMap((item) => {
    if (item.adminOnly && !isAdmin) return [];
    if (!item.children) return [item];
    const kids = item.children.filter((c) => !c.adminOnly || isAdmin);
    if (kids.length === 0) return [];
    if (kids.length === 1) return [{ ...kids[0], label: item.soloLabel ?? kids[0].label }];
    return [{ ...item, children: kids }];
  });
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", phase: "Phase 9" },
  { href: "/skills", label: "Skills", phase: "Phase 2" },
  { href: "/learning", label: "Learning", phase: "Phase 3" },
  { href: "/projects", label: "Projects", phase: "Phase 4" },
  { href: "/career", label: "Career", phase: "Phase 5" },
  { href: "/applications", label: "Applications", phase: "Track J" },
  { href: "/media", label: "Media", phase: "Group M" },
  { href: "/content", label: "Content", phase: "Phase 6" },
  {
    href: "/business",
    label: "Business",
    phase: "Organization platform",
    soloLabel: "Business Opportunities",
    children: [
      { href: "/business/organizations", label: "Organizations", phase: "Organization platform", adminOnly: true },
      { href: "/business/websites", label: "Websites", phase: "Organization platform", adminOnly: true },
      { href: "/business/agents", label: "Agents", phase: "Organization platform", adminOnly: true },
      { href: "/business/automations", label: "WhatsApp", phase: "Organization platform", adminOnly: true },
      { href: "/business/opportunities", label: "Opportunities", phase: "Phase 7" },
    ],
  },
  { href: "/knowledge", label: "Knowledge", phase: "Context P4" },
  { href: "/approvals", label: "Approval Inbox", phase: "Phase 9" },
  { href: "/activity", label: "Agent Activity", phase: "Phase 2.5 / 9" },
  { href: "/settings", label: "Settings", phase: "Track A" },
];
