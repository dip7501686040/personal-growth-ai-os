"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ChevronDownIcon, Loader2Icon, MenuIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { NAV_ITEMS, visibleNav, type NavItem } from "@/lib/nav";
import { resetDemoDataAction } from "@/app/(app)/actions";

/** Account email plus Sign out — always visible, no click-to-reveal — and,
 *  for the demo account only, a Reset button that wipes/reseeds the demo
 *  data on demand: the same reset logout and the daily cron already do,
 *  without needing to sign out first. */
function UserMenu({ email, isDemo }: { email: string; isDemo: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();

  const handleReset = () => {
    start(async () => {
      const res = await resetDemoDataAction();
      if (res?.ok) {
        toast.success(res.message);
        router.refresh();
      } else {
        toast.error(res?.message ?? "Reset failed.");
      }
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <p className="truncate text-xs text-muted-foreground" title={email}>
        {email}
      </p>
      {isDemo && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mb-1 w-full"
          disabled={pending}
          onClick={handleReset}
        >
          {pending && <Loader2Icon className="size-3.5 animate-spin" />}
          {pending ? "Resetting…" : "Reset demo data"}
        </Button>
      )}
      <form action="/auth/signout" method="post">
        <Button type="submit" variant="outline" size="sm" className="w-full">
          Sign out
        </Button>
      </form>
    </div>
  );
}

function NavLink({ item, active, onNavigate }: { item: NavItem; active: boolean; onNavigate: () => void }) {
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      className={cn(
        "rounded-md px-3 py-2 text-sm transition-colors",
        active
          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
          : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
      )}
    >
      {item.label}
    </Link>
  );
}

export function AppNav({
  email,
  isDemo = false,
  isAdmin = false,
}: {
  email: string;
  isDemo?: boolean;
  isAdmin?: boolean;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const items = visibleNav(NAV_ITEMS, isAdmin);
  // Every link on the page, so the most specific match can win (/business/organizations doesn't also light up /business).
  const links = items.flatMap((i) => (i.children ? i.children : [i]));
  const matches = (h: string) => pathname === h || pathname.startsWith(`${h}/`);
  const isActive = (item: NavItem) =>
    matches(item.href) && !links.some((o) => o.href.length > item.href.length && matches(o.href));
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  // while the drawer is open: lock scroll, close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open]);

  return (
    <>
      {/* mobile top bar */}
      <header className="sticky top-0 z-30 flex items-center gap-3 border-b bg-background px-4 py-3 md:hidden">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          className="-ml-1 rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <MenuIcon className="size-5" />
        </button>
        <span className="text-sm font-semibold">Personal Growth AI OS</span>
      </header>

      {/* backdrop (mobile only, when open) */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
          onClick={close}
          aria-hidden
        />
      )}

      {/* sidebar (desktop) / slide-in drawer (mobile) */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r bg-sidebar text-sidebar-foreground transition-transform duration-200 ease-out",
          "md:static md:z-auto md:w-60 md:shrink-0 md:translate-x-0 md:transition-none",
          open ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="flex items-start justify-between px-4 py-5">
          <div>
            <p className="text-sm font-semibold leading-tight">Personal Growth</p>
            <p className="text-sm font-semibold leading-tight">AI OS</p>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Close menu"
            className="-mr-1 rounded-md p-1 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground md:hidden"
          >
            <XIcon className="size-5" />
          </button>
        </div>

        <div className="border-b px-4 pb-3">
          <UserMenu email={email} isDemo={isDemo} />
        </div>

        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-2 pb-4">
          {items.map((item) => {
            if (item.children) {
              // A group is open while the page is inside it, unless the user folded it.
              const inside = matches(item.href);
              const expanded = collapsed[item.href] === undefined ? inside : !collapsed[item.href];
              return (
                <div key={item.href} className="flex flex-col gap-1">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setCollapsed((c) => ({ ...c, [item.href]: expanded }))}
                    className={cn(
                      "flex items-center justify-between rounded-md px-3 py-2 text-left text-sm transition-colors",
                      inside ? "font-medium text-sidebar-foreground" : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                    )}
                  >
                    {item.label}
                    <ChevronDownIcon className={cn("size-4 transition-transform", !expanded && "-rotate-90")} />
                  </button>
                  {expanded && (
                    <div className="ml-3 flex flex-col gap-1 border-l pl-2">
                      {item.children.map((child) => (
                        <NavLink key={child.href} item={child} active={isActive(child)} onNavigate={close} />
                      ))}
                    </div>
                  )}
                </div>
              );
            }
            return <NavLink key={item.href} item={item} active={isActive(item)} onNavigate={close} />;
          })}
        </nav>
      </aside>
    </>
  );
}
