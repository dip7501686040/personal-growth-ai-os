import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { requireAdmin } from "@/lib/access";
import { db } from "@/lib/db";
import { shops } from "@/lib/db/schema";
import { getShopAdminDetail } from "@/domain/shops/service";
import { listSellableAgents } from "@/control-plane/registry";
import {
  inviteAction,
  removeMemberAction,
  revokeInviteAction,
  setAgentAction,
  setLimitsAction,
  setStatusAction,
} from "../actions";
import { getShopLimits } from "@/domain/usage/limits";
import { usageToday } from "@/domain/usage/meter";
import { platformPool } from "@/domain/usage/quota";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Manage shop" };

export default async function ManageShopPage({ params }: { params: Promise<{ slug: string }> }) {
  await requireAdmin();
  const { slug } = await params;
  const [shop] = await db.select().from(shops).where(eq(shops.slug, slug)).limit(1);
  if (!shop) notFound();
  const { agents, invites, members } = await getShopAdminDetail(shop.id);
  const assigned = new Map(agents.map((a) => [a.agentId, a.enabled]));
  const [limits, today, pool] = await Promise.all([getShopLimits(shop.id), usageToday(shop.id), platformPool("booking_agent")]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/business/shops" className="text-sm underline text-muted-foreground">
          ← All shops
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{shop.name}</h1>
          <Badge variant={shop.status === "active" ? "secondary" : "outline"}>{shop.status}</Badge>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Chat link <span className="font-mono">/s/{shop.slug}</span> ·{" "}
          <Link className="underline" href={`/shop/${shop.slug}`}>
            Open the shop as its owner sees it
          </Link>
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Agents</CardTitle>
          <CardDescription>The owner sees only the agents switched on here.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {listSellableAgents().map((a) => {
            const on = assigned.get(a.id) === true;
            return (
              <form key={a.id} action={setAgentAction} className="flex items-center justify-between gap-3 rounded-md border p-3">
                <input type="hidden" name="shopId" value={shop.id} />
                <input type="hidden" name="agentId" value={a.id} />
                <input type="hidden" name="enabled" value={on ? "false" : "true"} />
                <div>
                  <p className="font-medium">{a.name}</p>
                  <p className="text-sm text-muted-foreground">{a.description}</p>
                </div>
                <Button type="submit" variant={on ? "outline" : "default"} size="sm">
                  {on ? "Switch off" : assigned.has(a.id) ? "Switch on" : "Add to shop"}
                </Button>
              </form>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>People</CardTitle>
          <CardDescription>
            An invited person signs in at the login page with a magic link and lands in this shop.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {members.map((m) => (
            <form key={m.id} action={removeMemberAction} className="flex items-center justify-between gap-3 text-sm">
              <input type="hidden" name="shopId" value={shop.id} />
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
              <input type="hidden" name="shopId" value={shop.id} />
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
            <input type="hidden" name="shopId" value={shop.id} />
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
            reached the shop&apos;s chat politely refuses new messages; nothing is billed.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            Today: {today.ai_calls} of {limits.aiCallsPerDay} AI calls · {today.runs} of {limits.runsPerDay} turns · {today.blocked} blocked by rate limits ·{" "}
            {today.refused} turned away
            {pool ? ` · platform pool ${pool.used}/${pool.limit} (${pool.model}; new chats stop at ${pool.stopAt})` : ""}
          </p>
          <form action={setLimitsAction} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="shopId" value={shop.id} />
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
          <CardDescription>A suspended shop&apos;s owners lose access and its chat link stops working.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={setStatusAction}>
            <input type="hidden" name="shopId" value={shop.id} />
            <input type="hidden" name="status" value={shop.status === "active" ? "suspended" : "active"} />
            <Button type="submit" variant="outline" size="sm">
              {shop.status === "active" ? "Suspend shop" : "Reactivate shop"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
