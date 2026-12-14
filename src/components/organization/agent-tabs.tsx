"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const TABS = [
  { path: "runs", label: "Run log" },
  { path: "workflow", label: "Workflow" },
  { path: "data", label: "Data" },
];

export function AgentTabs({ base }: { base: string }) {
  const pathname = usePathname();
  return (
    <div className="flex gap-1 border-b">
      {TABS.map((t) => {
        const active = pathname.startsWith(`${base}/${t.path}`);
        return (
          <Link
            key={t.path}
            href={`${base}/${t.path}`}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm transition-colors",
              active
                ? "border-primary font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </div>
  );
}
