import Link from "next/link";
import { requireAdmin } from "@/lib/access";
import { listWebsites } from "@/domain/websites/service";
import { parseWebsiteConfig, THEMES } from "@/domain/websites/config";
import { Badge } from "@/components/ui/badge";

export const metadata = { title: "Websites" };

export default async function WebsitesPage() {
  await requireAdmin();
  const sites = await listWebsites();
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Websites</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Every agent comes with one common website. Assigning an agent to an organization (Business → Agents) creates that organization&apos;s copy,
          which you customise here: template, colour, name and contact details.
        </p>
      </div>
      <div className="flex flex-col gap-3">
        {sites.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No websites yet. Assign an agent to an organization from <Link className="underline" href="/business/agents">Agents</Link>.
          </p>
        )}
        {sites.map((w) => {
          const config = parseWebsiteConfig(w.config);
          return (
            <Link key={w.id} href={`/business/websites/${w.id}`} className="rounded-md border p-4 hover:bg-accent">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  {config.siteName || w.organization.name} <span className="font-normal text-muted-foreground">· {w.agent.name}</span>
                </p>
                <Badge variant={w.status === "live" ? "secondary" : "outline"}>{w.status}</Badge>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {w.organization.name} · /o/{w.organization.slug}/{w.agent.ui.slug} · {config.template} template · {THEMES[config.theme].label}
              </p>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
