import { requireOrganizationAccess } from "@/lib/access";
import { listOrganizationAgentDefs } from "@/domain/organizations/service";
import { organizationUsageReport } from "@/domain/usage/report";
import type { QuotaMeter } from "@/domain/usage/quota";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const metadata = { title: "Usage" };
export const dynamic = "force-dynamic";

const nf = new Intl.NumberFormat("en-IN");

function Meter({ label, hint, m }: { label: string; hint: string; m: QuotaMeter }) {
  const tone = m.state === "full" ? "bg-destructive" : m.state === "warn" ? "bg-amber-500" : "bg-primary";
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-3xl tabular-nums">
          {nf.format(m.used)} <span className="text-base font-normal text-muted-foreground">of {nf.format(m.limit)} today</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={m.pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
          <div className={`h-full ${tone}`} style={{ width: `${m.pct}%` }} />
        </div>
        <p className="text-xs text-muted-foreground">
          {m.pct}% used · {hint}
        </p>
      </CardContent>
    </Card>
  );
}

export default async function OrganizationUsagePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { access, organization } = await requireOrganizationAccess(slug);
  const agents = await listOrganizationAgentDefs(organization.id, { includeDisabled: access.role === "admin" });
  const agentId = agents[0]?.id ?? "booking_agent";
  const r = await organizationUsageReport(organization.id, agentId);
  const { summary } = r;

  const reset = new Intl.DateTimeFormat("en-IN", { timeZone: organization.timezone, weekday: "short", hour: "numeric", minute: "2-digit" }).format(summary.resetsAt);
  const peak = Math.max(1, ...r.week.map((d) => d.counts.ai_calls));
  const failedRate = r.month.runs ? Math.round((r.month.failed_runs / r.month.runs) * 100) : 0;
  const callsPerTurn = r.month.runs ? (r.month.ai_calls / r.month.runs).toFixed(1) : "—";

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Usage</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          How much of your free daily allowance the assistant has used. It costs nothing: when the allowance runs out, customers are asked to contact
          you directly. It resets at {reset} ({organization.timezone}).
        </p>
      </div>

      {summary.closed ? (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <strong>The assistant is not taking new chats right now.</strong>{" "}
          {summary.closed.reason === "platform"
            ? "The shared AI quota for today is used up. It reopens at the reset time above."
            : "Your daily allowance is used up. It reopens at the reset time above — ask the platform admin if you need a larger one."}
        </div>
      ) : summary.aiCalls.state === "warn" || summary.runs.state === "warn" ? (
        <div role="status" className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
          You have used over 80% of today&apos;s allowance. New chats will pause when it is used up.
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Meter label="AI replies (model calls)" hint={`about ${callsPerTurn} per customer message`} m={summary.aiCalls} />
        <Meter label="Customer messages answered" hint="each starts one assistant run" m={summary.runs} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Last 7 days</CardTitle>
          <CardDescription>AI calls per day (bar height) and customer messages.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex h-32 items-end gap-2" role="img" aria-label="AI calls per day for the last 7 days">
            {r.week.map((d) => (
              <div key={d.day} className="flex flex-1 flex-col items-center justify-end gap-1">
                <span className="text-[11px] tabular-nums text-muted-foreground">{d.counts.ai_calls}</span>
                <div className="w-full rounded-t bg-primary/80" style={{ height: `${Math.max(2, Math.round((d.counts.ai_calls / peak) * 88))}px` }} />
              </div>
            ))}
          </div>
          <div className="mt-1 flex gap-2">
            {r.week.map((d) => (
              <div key={d.day} className="flex-1 text-center text-[11px] text-muted-foreground">
                {d.day.slice(5)}
                <br />
                {d.counts.messages} msg
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-4">
        {[
          ["Last 30 days · AI calls", nf.format(r.month.ai_calls)],
          ["Last 30 days · messages", nf.format(r.month.messages)],
          ["Last 30 days · tokens", nf.format(r.month.input_tokens + r.month.output_tokens)],
          ["Failed runs (30 days)", `${nf.format(r.month.failed_runs)}${r.month.runs ? ` · ${failedRate}%` : ""}`],
        ].map(([label, value]) => (
          <Card key={label}>
            <CardHeader>
              <CardDescription>{label}</CardDescription>
              <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
            </CardHeader>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Health</CardTitle>
          <CardDescription>Things that slow customers down or turn them away.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2 text-sm">
          <Badge variant="secondary">Today: {summary.today.blocked} requests blocked by rate limits</Badge>
          <Badge variant="secondary">Today: {summary.today.refused} messages turned away (allowance used)</Badge>
          <Badge variant="secondary">Today: {summary.today.model_fallbacks} replies from the backup model</Badge>
          <Badge variant="secondary">Today: {summary.today.failed_runs} failed runs</Badge>
        </CardContent>
      </Card>

      {r.byAgent.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>By agent · last 7 days</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Agent</TableHead>
                  <TableHead className="text-right">Runs</TableHead>
                  <TableHead className="text-right">Waiting for you</TableHead>
                  <TableHead className="text-right">Failed</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.byAgent.map((a) => (
                  <TableRow key={a.agentName}>
                    <TableCell>{a.agentName.replace(/_/g, " ")}</TableCell>
                    <TableCell className="text-right tabular-nums">{a.runs}</TableCell>
                    <TableCell className="text-right tabular-nums">{a.waiting}</TableCell>
                    <TableCell className="text-right tabular-nums">{a.failed}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
