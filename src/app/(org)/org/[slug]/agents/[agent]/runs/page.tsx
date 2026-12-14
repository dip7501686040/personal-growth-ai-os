import Link from "next/link";
import { notFound } from "next/navigation";
import { requireOrganizationAccess } from "@/lib/access";
import { getOrganizationAgent, listOrganizationRuns } from "@/domain/organizations/service";
import { fmtDateTime } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const metadata = { title: "Run log" };

export default async function RunLogPage({ params }: { params: Promise<{ slug: string; agent: string }> }) {
  const { slug, agent } = await params;
  const { access, organization } = await requireOrganizationAccess(slug);
  const def = await getOrganizationAgent(organization.id, agent, { admin: access.role === "admin" });
  if (!def) notFound();
  const runs = await listOrganizationRuns(organization.id, def.id);

  if (runs.length === 0)
    return <p className="text-sm text-muted-foreground">No runs yet. Runs appear here as customers chat with the agent.</p>;

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Started</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Step</TableHead>
          <TableHead className="text-right">Cost (USD)</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((r) => (
          <TableRow key={r.id}>
            <TableCell>{fmtDateTime(r.createdAt)}</TableCell>
            <TableCell>
              <Badge variant={r.status === "failed" ? "outline" : "secondary"}>{r.status.replace(/_/g, " ")}</Badge>
            </TableCell>
            <TableCell className="text-muted-foreground">{r.currentStep ?? "—"}</TableCell>
            <TableCell className="text-right tabular-nums">{r.estimatedCostUsd ?? "—"}</TableCell>
            <TableCell className="text-right">
              <Link className="text-sm underline" href={`/org/${organization.slug}/agents/${def.ui.slug}/runs/${r.id}`}>
                Details
              </Link>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
