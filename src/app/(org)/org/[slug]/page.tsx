import Link from "next/link";
import { requireOrganizationAccess } from "@/lib/access";
import { getOrganizationOverview, listOrganizationAgentDefs } from "@/domain/organizations/service";
import { env } from "@/lib/env";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Organization overview" };

export default async function OrganizationOverviewPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access, organization } = await requireOrganizationAccess(slug);
  const [stats, agents] = await Promise.all([
    getOrganizationOverview(organization.id),
    listOrganizationAgentDefs(organization.id, { includeDisabled: access.role === "admin" }),
  ]);
  const chatUrl = `${env.APP_URL}/o/${organization.slug}`;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{organization.name}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Customer chat link: <span className="font-mono">{chatUrl}</span>{" "}
          <Badge variant="outline">coming with the booking agent</Badge>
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
          {agents.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No agents are assigned to this organization yet. The platform admin can add one.
            </p>
          )}
          {agents.map((a) => (
            <Link
              key={a.id}
              href={`/org/${organization.slug}/agents/${a.ui.slug}`}
              className="rounded-md border p-3 hover:bg-accent"
            >
              <p className="font-medium">{a.name}</p>
              <p className="text-sm text-muted-foreground">{a.description}</p>
            </Link>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
