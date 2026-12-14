import Link from "next/link";
import { requireAdmin } from "@/lib/access";
import { listSellableAgents } from "@/control-plane/registry";
import { listAllOrganizations } from "@/domain/organizations/service";
import { listWebsites } from "@/domain/websites/service";
import { assignAgentAction } from "../websites/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Agents" };

export default async function AgentsPage() {
  await requireAdmin();
  const [orgs, sites] = await Promise.all([listAllOrganizations(), listWebsites()]);
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Agents</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          The agents you can sell. Assigning one to an organization creates that organization&apos;s website from the agent&apos;s common template, as a
          draft you then customise and make live.
        </p>
      </div>
      {listSellableAgents().map((agent) => {
        const mine = sites.filter((w) => w.agentId === agent.id);
        const without = orgs.filter((o) => !mine.some((w) => w.organizationId === o.id));
        return (
          <Card key={agent.id}>
            <CardHeader>
              <CardTitle>{agent.name}</CardTitle>
              <CardDescription>{agent.description}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <p className="text-sm font-medium">Assigned to {mine.length} organization{mine.length === 1 ? "" : "s"}</p>
                {mine.map((w) => (
                  <Link key={w.id} href={`/business/websites/${w.id}`} className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm hover:bg-accent">
                    <span>{w.organization.name}</span>
                    <Badge variant={w.status === "live" ? "secondary" : "outline"}>{w.status}</Badge>
                  </Link>
                ))}
              </div>
              {without.length > 0 ? (
                <form action={assignAgentAction} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="agentId" value={agent.id} />
                  <div className="w-64">
                    <NativeSelect name="organizationId" required defaultValue="" aria-label={`Organization to give ${agent.name} to`}>
                      <option value="" disabled>
                        Choose an organization…
                      </option>
                      {without.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                  <Button type="submit" size="sm">
                    Assign &amp; create website
                  </Button>
                </form>
              ) : (
                <p className="text-sm text-muted-foreground">Every organization already has this agent.</p>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
