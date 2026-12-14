import Link from "next/link";
import { requireAdmin } from "@/lib/access";
import { listAllOrganizations } from "@/domain/organizations/service";
import { listAutomations } from "@/domain/automations/service";
import { CreateAutomationForm } from "@/components/automation/create-automation-form";
import { AUTOMATION_STATUS_LABEL } from "@/components/automation/automation-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "WhatsApp" };

export default async function AutomationsPage() {
  await requireAdmin();
  const [orgs, items] = await Promise.all([listAllOrganizations(), listAutomations()]);
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">WhatsApp</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          The WhatsApp automations you provide to organizations: an agent answering on WhatsApp (optionally alongside a website), or another task.
          Each automation has the shop&apos;s own WhatsApp number (add it right on its page), a status that owners can see, and answers customers once it is Testing or Live.{" "}
          <Link className="underline" href="/business/automations/templates">
            Message templates
          </Link>{" "}
          let owner decisions reach customers after WhatsApp&apos;s 24-hour window.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>New automation</CardTitle>
          <CardDescription>Creates it as planned; link the agent, website and number on its page.</CardDescription>
        </CardHeader>
        <CardContent>
          <CreateAutomationForm organizations={orgs.map((o) => ({ id: o.id, name: o.name }))} />
        </CardContent>
      </Card>
      <div className="flex flex-col gap-3">
        {items.length === 0 && <p className="text-sm text-muted-foreground">No automations yet.</p>}
        {items.map((a) => (
          <Link key={a.id} href={`/business/automations/${a.id}`} className="rounded-md border p-4 hover:bg-accent">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">
                {a.name} <span className="font-normal text-muted-foreground">· {a.organization.name}</span>
              </p>
              <Badge variant={a.status === "live" ? "secondary" : "outline"}>{AUTOMATION_STATUS_LABEL[a.status]}</Badge>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {a.kind === "agent" ? (a.agent ? `${a.agent.name} on WhatsApp` : "Agent not chosen yet") : "Task"}
              {a.websiteLabel ? ` · with the ${a.websiteLabel}` : ""}
              {a.phone ? ` · ${a.phone}` : " · no number yet"}
            </p>
          </Link>
        ))}
      </div>
    </div>
  );
}
