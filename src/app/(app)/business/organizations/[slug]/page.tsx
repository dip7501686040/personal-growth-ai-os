import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { requireAdmin } from "@/lib/access";
import { db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import { getOrganizationAdminDetail, getOrganizationDeletionSummary } from "@/domain/organizations/service";
import { listSellableAgents } from "@/control-plane/registry";
import { listWebsitesForOrganization } from "@/domain/websites/service";
import { assignAgentAction } from "../../websites/actions";
import {
  inviteAction,
  removeMemberAction,
  renameOrganizationAction,
  revokeInviteAction,
  setLimitsAction,
  setStatusAction,
} from "../actions";
import { getOrganizationLimits } from "@/domain/usage/limits";
import { usageToday } from "@/domain/usage/meter";
import { platformPool } from "@/domain/usage/quota";
import { DeleteOrganizationForm } from "@/components/organization/delete-organization-form";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Manage organization" };

export default async function ManageOrganizationPage({ params }: { params: Promise<{ slug: string }> }) {
  await requireAdmin();
  const { slug } = await params;
  const [organization] = await db.select().from(organizations).where(eq(organizations.slug, slug)).limit(1);
  if (!organization) notFound();
  const { invites, members } = await getOrganizationAdminDetail(organization.id);
  const [limits, today, pool, summary, sites] = await Promise.all([
    getOrganizationLimits(organization.id),
    usageToday(organization.id),
    platformPool("booking_agent"),
    getOrganizationDeletionSummary(organization.id),
    listWebsitesForOrganization(organization.id),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/business/organizations" className="text-sm underline text-muted-foreground">
          ← All organizations
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{organization.name}</h1>
          <Badge variant={organization.status === "active" ? "secondary" : "outline"}>{organization.status}</Badge>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Chat link <span className="font-mono">/o/{organization.slug}</span> ·{" "}
          <Link className="underline" href={`/org/${organization.slug}`}>
            Open the organization as its owner sees it
          </Link>
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Details</CardTitle>
          <CardDescription>
            The name can change any time. The link name <span className="font-mono">{organization.slug}</span> is fixed, because customers&apos; links
            and website embeds use it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={renameOrganizationAction} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="organizationId" value={organization.id} />
            <Input name="name" defaultValue={organization.name} required minLength={2} maxLength={80} className="max-w-xs" />
            <Button type="submit" size="sm">
              Save name
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Agents &amp; websites</CardTitle>
          <CardDescription>
            Each agent has a website for this organization. The owner sees the agents listed here (read-only); customers reach the live ones.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {listSellableAgents().map((a) => {
            const site = sites.find((w) => w.agentId === a.id);
            return (
              <div key={a.id} className="flex items-center justify-between gap-3 rounded-md border p-3">
                <div>
                  <p className="font-medium">{a.name}</p>
                  <p className="text-sm text-muted-foreground">{a.description}</p>
                </div>
                {site ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge variant={site.status === "live" ? "secondary" : "outline"}>{site.status}</Badge>
                    <Link href={`/business/websites/${site.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                      Manage website
                    </Link>
                  </div>
                ) : (
                  <form action={assignAgentAction}>
                    <input type="hidden" name="organizationId" value={organization.id} />
                    <input type="hidden" name="agentId" value={a.id} />
                    <Button type="submit" size="sm">
                      Assign &amp; create website
                    </Button>
                  </form>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>People</CardTitle>
          <CardDescription>
            An invited person signs in at the login page with a magic link and lands in this organization.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {members.map((m) => (
            <form key={m.id} action={removeMemberAction} className="flex items-center justify-between gap-3 text-sm">
              <input type="hidden" name="organizationId" value={organization.id} />
              <input type="hidden" name="memberId" value={m.id} />
              <span>
                {m.email ?? "unknown user"} <Badge variant="outline">{m.role}</Badge>
              </span>
              <Button type="submit" variant="ghost" size="sm">
                Remove
              </Button>
            </form>
          ))}
          {invites.map((i) => (
            <form key={i.id} action={revokeInviteAction} className="flex items-center justify-between gap-3 text-sm">
              <input type="hidden" name="organizationId" value={organization.id} />
              <input type="hidden" name="inviteId" value={i.id} />
              <span>
                {i.email} <Badge variant="outline">invited · {i.role}</Badge>
              </span>
              <Button type="submit" variant="ghost" size="sm">
                Cancel invite
              </Button>
            </form>
          ))}
          <form action={inviteAction} className="flex flex-wrap items-center gap-2 pt-2">
            <input type="hidden" name="organizationId" value={organization.id} />
            <input type="hidden" name="role" value="owner" />
            <Input name="email" type="email" placeholder="owner@example.com" required className="max-w-xs" />
            <Button type="submit" size="sm">
              Invite owner
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Free-tier allowance</CardTitle>
          <CardDescription>
            Per quota day (resets at midnight Pacific time, when Gemini&apos;s free tier does). A customer turn is about 6 model calls. When a limit is
            reached the organization&apos;s chat politely refuses new messages; nothing is billed.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            Today: {today.ai_calls} of {limits.aiCallsPerDay} AI calls · {today.runs} of {limits.runsPerDay} turns · {today.blocked} blocked by rate limits ·{" "}
            {today.refused} turned away
            {pool ? ` · platform pool ${pool.used}/${pool.limit} (${pool.model}; new chats stop at ${pool.stopAt})` : ""}
          </p>
          <form action={setLimitsAction} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="organizationId" value={organization.id} />
            <label className="flex flex-col gap-1 text-sm">
              AI calls per day
              <Input name="aiCallsPerDay" type="number" min={0} max={100000} defaultValue={limits.aiCallsPerDay} className="w-36" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Turns per day
              <Input name="runsPerDay" type="number" min={0} max={100000} defaultValue={limits.runsPerDay} className="w-36" />
            </label>
            <Button type="submit" size="sm">
              Save
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Status</CardTitle>
          <CardDescription>A suspended organization&apos;s owners lose access and its chat link stops working.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={setStatusAction}>
            <input type="hidden" name="organizationId" value={organization.id} />
            <input type="hidden" name="status" value={organization.status === "active" ? "suspended" : "active"} />
            <Button type="submit" variant="outline" size="sm">
              {organization.status === "active" ? "Suspend organization" : "Reactivate organization"}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card className="border-destructive/40">
        <CardHeader>
          <CardTitle>Delete organization</CardTitle>
          <CardDescription>
            This permanently removes {organization.name} and cannot be undone: {summary.members} member(s), {summary.invites} invite(s),{" "}
            {summary.customers} customer(s), {summary.conversations} chat(s), {summary.bookings} booking(s) and {summary.orders} order(s), plus its
            services, hours, catalog, agents and usage. Its chat link stops working. To pause it instead, use Suspend above.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <DeleteOrganizationForm organizationId={organization.id} name={organization.name} />
        </CardContent>
      </Card>
    </div>
  );
}
