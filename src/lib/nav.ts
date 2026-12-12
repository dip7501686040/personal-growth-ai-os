export type NavItem = {
  href: string;
  label: string;
  /** Phase that fills this page with real functionality. */
  phase: string;
  /** Only shown to the platform admin (never the demo account). */
  adminOnly?: boolean;
};

export const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", phase: "Phase 9" },
  { href: "/skills", label: "Skills", phase: "Phase 2" },
  { href: "/learning", label: "Learning", phase: "Phase 3" },
  { href: "/projects", label: "Projects", phase: "Phase 4" },
  { href: "/career", label: "Career", phase: "Phase 5" },
  { href: "/applications", label: "Applications", phase: "Track J" },
  { href: "/media", label: "Media", phase: "Group M" },
  { href: "/content", label: "Content", phase: "Phase 6" },
  { href: "/business", label: "Business Opportunities", phase: "Phase 7" },
  { href: "/business/shops", label: "Business · Shops & agents", phase: "Shop agents", adminOnly: true },
  { href: "/knowledge", label: "Knowledge", phase: "Context P4" },
  { href: "/approvals", label: "Approval Inbox", phase: "Phase 9" },
  { href: "/activity", label: "Agent Activity", phase: "Phase 2.5 / 9" },
  { href: "/settings", label: "Settings", phase: "Track A" },
];
