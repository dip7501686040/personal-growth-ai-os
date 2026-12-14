import Link from "next/link";
import { requireAdmin } from "@/lib/access";
import { listAllOrganizations } from "@/domain/organizations/service";
import { platformHealth } from "@/domain/usage/platform";
import { usageTodayForOrganizations } from "@/domain/usage/meter";
import { CreateOrganizationForm } from "@/components/organization/create-organization-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Organizations" };

export default async function OrganizationsPage() {
  await requireAdmin();
  const all = await listAllOrganizations();
  const [health, callsToday] = await Promise.all([platformHealth(), usageTodayForOrganizations(all.map((s) => s.id), "ai_calls")]);
  const { pool } = health;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Organizations</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Each organization gets its own chat link, its own agents and its own owner login. Organization owners only ever
          see their own organization.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {pool && (
          <Card>
            <CardHeader>
              <CardDescription>Shared free AI pool today ({pool.model})</CardDescription>
              <CardTitle className="text-2xl tabular-nums">
                {pool.used} <span className="text-base font-normal text-muted-foreground">of {pool.limit}</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">New customer chats stop at {pool.stopAt}.</CardContent>
          </Card>
        )}
        <Card>
          <CardHeader>
            <CardDescription>Workflow instances in use</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {health.slots.used} <span className="text-base font-normal text-muted-foreground">of {health.slots.limit}</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">New chats stop at {health.slots.stopAt}. Each waiting booking holds one.</CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardDescription>Database size</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {(health.db.bytes / 1024 / 1024).toFixed(0)} MB <span className="text-base font-normal text-muted-foreground">of 500 ({health.db.pct}%)</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">Old chats and logs are trimmed every night.</CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>New organization</CardTitle>
          <CardDescription>Creates the organization and, if you give an email, invites its owner.</CardDescription>
        </CardHeader>
        <CardContent>
          <CreateOrganizationForm />
        </CardContent>
      </Card>

      <div className="flex flex-col gap-3">
        {all.length === 0 && <p className="text-sm text-muted-foreground">No organizations yet.</p>}
        {all.map((s) => (
          <Link key={s.id} href={`/business/organizations/${s.slug}`} className="rounded-md border p-4 hover:bg-accent">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">{s.name}</p>
              <Badge variant={s.status === "active" ? "secondary" : "outline"}>{s.status}</Badge>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              /o/{s.slug} · {s.agents.length ? s.agents.join(", ") : "no agents"} · {s.members} member
              {s.members === 1 ? "" : "s"}
              {s.invites > 0 ? ` · ${s.invites} invited` : ""} · {callsToday.get(s.id) ?? 0} AI calls today
            </p>
          </Link>
        ))}
      </div>
    </div>
  );
}
