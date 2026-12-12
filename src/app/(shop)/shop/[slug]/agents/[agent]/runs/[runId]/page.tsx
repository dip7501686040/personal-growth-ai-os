import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireShopAccess } from "@/lib/access";
import { getShopAgent, getShopRun } from "@/domain/shops/service";
import { fmtDateTime } from "@/lib/format";
import { Badge } from "@/components/ui/badge";

export const metadata = { title: "Run details" };

export default async function RunDetailPage({
  params,
}: {
  params: Promise<{ slug: string; agent: string; runId: string }>;
}) {
  const { slug, agent, runId } = await params;
  const { access, shop } = await requireShopAccess(slug);
  const def = await getShopAgent(shop.id, agent, { admin: access.role === "admin" });
  if (!def || !z.uuid().safeParse(runId).success) notFound();
  const data = await getShopRun(shop.id, runId);
  if (!data || data.run.agentName !== def.id) notFound();
  const { run, events } = data;

  return (
    <div className="flex flex-col gap-4">
      <Link href={`/shop/${shop.slug}/agents/${def.ui.slug}/runs`} className="text-sm underline text-muted-foreground">
        ← Run log
      </Link>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Badge variant="secondary">{run.status.replace(/_/g, " ")}</Badge>
        <span className="text-muted-foreground">Started {fmtDateTime(run.createdAt)}</span>
        {run.modelUsed && <span className="text-muted-foreground">Model {run.modelUsed}</span>}
      </div>
      {run.error && <p className="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{run.error}</p>}
      <ol className="flex flex-col gap-2">
        {events.length === 0 && <li className="text-sm text-muted-foreground">No events recorded.</li>}
        {events.map((e) => (
          <li key={e.id} className="rounded-md border p-3 text-sm">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{e.step ?? "step"}</span>
              <span>{fmtDateTime(e.ts)}</span>
            </div>
            <p className={e.level === "error" ? "text-destructive" : undefined}>{e.message}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
