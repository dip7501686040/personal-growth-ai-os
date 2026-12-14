import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/lib/access";
import { getAutomation } from "@/domain/automations/service";
import { listWebsitesForOrganization } from "@/domain/websites/service";
import { removeAutomationAction } from "../actions";
import { AUTOMATION_STATUS_LABEL, AutomationForm } from "@/components/automation/automation-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "WhatsApp automation" };

export default async function AutomationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const automation = await getAutomation(id.data);
  if (!automation) notFound();
  const sites = await listWebsitesForOrganization(automation.organizationId);
  const agents = [...new Map(sites.map((w) => [w.agentId, { id: w.agentId, name: w.agent.name }])).values()];

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/business/automations" className="text-sm underline text-muted-foreground">
          ← All WhatsApp automations
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{automation.name}</h1>
          <Badge variant={automation.status === "live" ? "secondary" : "outline"}>{AUTOMATION_STATUS_LABEL[automation.status]}</Badge>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          For{" "}
          <Link className="underline" href={`/business/organizations/${automation.organization.slug}`}>
            {automation.organization.name}
          </Link>
          . Messages aren&apos;t sent from this app yet: this records the automation and how far along it is. The organization&apos;s owner sees it
          (read-only), so only set Live once it really is.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
          <CardDescription>Live needs the WhatsApp number, and for an agent automation the agent.</CardDescription>
        </CardHeader>
        <CardContent>
          <AutomationForm
            automation={{ ...automation, kind: automation.kind, status: automation.status }}
            agents={agents}
            websites={sites.map((w) => ({ id: w.id, label: `${w.agent.name} website` }))}
          />
        </CardContent>
      </Card>
      <Card className="border-destructive/40">
        <CardHeader>
          <CardTitle>Delete automation</CardTitle>
          <CardDescription>Removes this entry only. The organization and its agents and websites are untouched.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={removeAutomationAction}>
            <input type="hidden" name="automationId" value={automation.id} />
            <Button type="submit" variant="destructive" size="sm">
              Delete automation
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
