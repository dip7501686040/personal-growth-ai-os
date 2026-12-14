import Link from "next/link";
import { requireOrganizationAccess } from "@/lib/access";
import { getOrganizationOverview } from "@/domain/organizations/service";
import { listWebsitesForOrganization } from "@/domain/websites/service";
import { listAutomationsForOrganization } from "@/domain/automations/service";
import { AUTOMATION_STATUS_LABEL } from "@/components/automation/automation-form";
import { env } from "@/lib/env";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Organization overview" };

export default async function OrganizationOverviewPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access, organization } = await requireOrganizationAccess(slug);
  const [stats, allSites, allAutomations] = await Promise.all([
    getOrganizationOverview(organization.id),
    listWebsitesForOrganization(organization.id),
    listAutomationsForOrganization(organization.id),
  ]);
  // A paused automation is hidden from owners, like a paused website.
  const automations = allAutomations.filter((a) => access.role === "admin" || a.status !== "paused");
  // Owners see their agents and websites read-only; a paused one is hidden from them (the admin still sees it).
  const sites = allSites.filter((w) => access.role === "admin" || w.status !== "paused");
  const liveSites = sites.filter((w) => w.status === "live");

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{organization.name}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {liveSites.length === 0
            ? "Your website isn't live yet."
            : liveSites.map((w) => (
                <span key={w.id} className="mr-4">
                  {w.agent.ui.label} website: <span className="font-mono">{env.APP_URL}/o/{organization.slug}/{w.agent.ui.slug}</span>
                </span>
              ))}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {[
          ["Bookings", stats.bookings],
          ["Orders", stats.orders],
          ["Agent runs", stats.runs],
        ].map(([label, n]) => (
          <Card key={label}>
            <CardHeader>
              <CardDescription>{label}</CardDescription>
              <CardTitle className="text-3xl">{n}</CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Your agents</CardTitle>
          <CardDescription>Each agent has a run log, a workflow view and its data.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {sites.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No agents are assigned to this organization yet. The platform admin can add one.
            </p>
          )}
          {sites.map((w) => (
            <Link
              key={w.id}
              href={`/org/${organization.slug}/agents/${w.agent.ui.slug}`}
              className="rounded-md border p-3 hover:bg-accent"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="font-medium">{w.agent.name}</p>
                <Badge variant={w.status === "live" ? "secondary" : "outline"}>website {w.status}</Badge>
              </div>
              <p className="text-sm text-muted-foreground">{w.agent.description}</p>
            </Link>
          ))}
        </CardContent>
      </Card>

      {automations.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>WhatsApp</CardTitle>
            <CardDescription>The WhatsApp automations provided to you. Your platform contact manages them.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {automations.map((a) => (
              <div key={a.id} className="rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-medium">{a.name}</p>
                  <Badge variant={a.status === "live" ? "secondary" : "outline"}>{AUTOMATION_STATUS_LABEL[a.status]}</Badge>
                </div>
                <p className="text-sm text-muted-foreground">
                  {a.kind === "agent" ? (a.agent ? `${a.agent.name} on WhatsApp` : "Agent") : "Task"}
                  {a.phone ? ` · ${a.phone}` : ""}
                </p>
                {a.description && <p className="mt-1 text-sm">{a.description}</p>}
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
