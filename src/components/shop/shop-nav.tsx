"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

export type ShopNavAgent = { slug: string; label: string };

/** Sidebar for a shop: Overview plus one entry per agent the shop has. */
export function ShopNav({
  shopSlug,
  shopName,
  email,
  agents,
  adminView,
  canManage,
}: {
  shopSlug: string;
  shopName: string;
  email: string;
  agents: ShopNavAgent[];
  adminView: boolean;
  canManage: boolean;
}) {
  const pathname = usePathname();
  const base = `/shop/${shopSlug}`;
  const link = (href: string, label: string, active: boolean) => (
    <Link
      key={href}
      href={href}
      className={cn(
        "rounded-md px-3 py-2 text-sm transition-colors",
        active
          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
          : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
      )}
    >
      {label}
    </Link>
  );

  return (
    <aside className="flex w-full shrink-0 flex-col border-b bg-sidebar text-sidebar-foreground md:w-60 md:border-b-0 md:border-r">
      <div className="px-4 py-5">
        <p className="text-xs text-muted-foreground">{adminView ? "Shop (admin view)" : "Your shop"}</p>
        <p className="text-sm font-semibold leading-tight">{shopName}</p>
      </div>
      <div className="flex flex-col gap-2 border-b px-4 pb-3">
        <p className="truncate text-xs text-muted-foreground" title={email}>
          {email}
        </p>
        {adminView && (
          <Link href="/business/shops" className="text-xs underline text-muted-foreground">
            ← All shops
          </Link>
        )}
        <form action="/auth/signout" method="post">
          <Button type="submit" variant="outline" size="sm" className="w-full">
            Sign out
          </Button>
        </form>
      </div>
      <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-2 py-3">
        {link(base, "Overview", pathname === base)}
        {agents.length > 0 && (
          <p className="px-3 pt-3 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Agents
          </p>
        )}
        {agents.map((a) =>
          link(`${base}/agents/${a.slug}`, a.label, pathname.startsWith(`${base}/agents/${a.slug}`)),
        )}
        <p className="px-3 pt-3 pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Shop</p>
        {link(`${base}/usage`, "Usage", pathname.startsWith(`${base}/usage`))}
        {canManage && link(`${base}/settings`, "Setup", pathname.startsWith(`${base}/settings`))}
      </nav>
    </aside>
  );
}
