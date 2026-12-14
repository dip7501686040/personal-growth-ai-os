import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/lib/access";
import { env } from "@/lib/env";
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
          . The organization&apos;s owner sees this automation read-only.{" "}
          {automation.kind === "agent"
            ? "Testing and Live both answer customers who write to the number; Planned and Paused don't."
            : "Task automations are only recorded here for now; nothing runs them yet."}
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
          <CardDescription>Live needs the WhatsApp number and, for an agent automation, the agent and Meta&apos;s phone number ID.</CardDescription>
        </CardHeader>
        <CardContent>
          <AutomationForm
            automation={{ ...automation, kind: automation.kind, status: automation.status }}
            agents={agents}
            websites={sites.map((w) => ({ id: w.id, label: `${w.agent.name} website` }))}
          />
        </CardContent>
      </Card>
      {automation.kind === "agent" && (
        <Card>
          <CardHeader>
            <CardTitle>Connect to WhatsApp</CardTitle>
            <CardDescription>One-time setup in your Meta app (developers.facebook.com) → WhatsApp → Configuration.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            <p>
              Webhook callback URL: <span className="font-mono">{env.APP_URL}/api/whatsapp/webhook</span>
            </p>
            <ul className="list-inside list-disc text-muted-foreground">
              <li>Verify token: the value of <span className="font-mono">WHATSAPP_VERIFY_TOKEN</span> {env.WHATSAPP_VERIFY_TOKEN ? "(set)" : "(not set yet)"}</li>
              <li>Subscribe to the <span className="font-mono">messages</span> field.</li>
              <li>Secrets in this app: access token {env.WHATSAPP_ACCESS_TOKEN ? "set" : "NOT set"}, app secret {env.WHATSAPP_APP_SECRET ? "set" : "NOT set"}.</li>
              <li>Paste the number&apos;s <em>Phone number ID</em> above, set the status to Testing, then message the number from a verified test phone.</li>
            </ul>
            <p className="text-muted-foreground">
              Replies are free-form text and go out only within 24 hours of the customer&apos;s last message. Meta may bill for messages beyond its free allowance:
              check its current pricing for your country before going live.
            </p>
          </CardContent>
        </Card>
      )}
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
