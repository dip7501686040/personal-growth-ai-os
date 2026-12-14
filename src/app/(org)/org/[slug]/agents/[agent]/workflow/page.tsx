import { notFound } from "next/navigation";
import { requireOrganizationAccess } from "@/lib/access";
import { getOrganizationAgent } from "@/domain/organizations/service";
import { subagentsOf } from "@/control-plane/registry";
import type { AgentDefinition } from "@/control-plane/schema";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Workflow" };

function Chips({ items, empty = "none" }: { items: string[]; empty?: string }) {
  if (items.length === 0) return <span className="text-sm text-muted-foreground">{empty}</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {items.map((i) => (
        <Badge key={i} variant="outline" className="font-mono">
          {i}
        </Badge>
      ))}
    </span>
  );
}

function AgentCard({ a, label }: { a: AgentDefinition; label: string }) {
  const guard = a.guardrails;
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle>{a.name}</CardTitle>
        <p className="text-sm text-muted-foreground">{a.description}</p>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm sm:grid-cols-[10rem_1fr]">
        <span className="text-muted-foreground">Model</span>
        <span>
          {a.model.provider} · {a.model.model}
        </span>
        <span className="text-muted-foreground">Tools</span>
        <Chips items={a.tools} />
        <span className="text-muted-foreground">Checks on input</span>
        <Chips items={guard.input} />
        <span className="text-muted-foreground">Tool limits</span>
        <Chips
          items={Object.entries(guard.tool_call).map(
            ([t, v]) => `${t}: ${Object.entries(v).map(([k, x]) => `${k}=${x}`).join(", ")}`,
          )}
        />
        <span className="text-muted-foreground">Checks on reply</span>
        <Chips items={guard.output} />
        <span className="text-muted-foreground">Needs approval</span>
        <span>
          {a.hitl.require_approval_for.length === 0 ? (
            <span className="text-muted-foreground">none</span>
          ) : (
            <>
              <Chips items={a.hitl.require_approval_for} /> by the {a.hitl.approver.replace("_", " ")}; if nobody
              answers within {a.hitl.timeout} it is {a.hitl.on_timeout === "reject" ? "rejected" : "escalated"}.
            </>
          )}
        </span>
        <span className="text-muted-foreground">Limits</span>
        <span>
          up to {a.limits.max_steps} steps, {a.limits.max_llm_calls} model calls, {a.limits.timeout}
        </span>
      </CardContent>
    </Card>
  );
}

/** How the agent works, straight from its definition in the control plane. */
export default async function WorkflowPage({ params }: { params: Promise<{ slug: string; agent: string }> }) {
  const { slug, agent } = await params;
  const { access, organization } = await requireOrganizationAccess(slug);
  const def = await getOrganizationAgent(organization.id, agent, { admin: access.role === "admin" });
  if (!def) notFound();
  const subs = subagentsOf(def.id);

  return (
    <div className="flex flex-col gap-4">
      <AgentCard a={def} label="Supervisor — talks to the customer" />
      {subs.map((s) => (
        <div key={s.id} className="ml-4 border-l-2 pl-4 md:ml-8">
          <AgentCard a={s} label="Subagent — handed work by the supervisor" />
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        Version {def.version}. Every model call, tool call and check is recorded in the run log.
      </p>
    </div>
  );
}
