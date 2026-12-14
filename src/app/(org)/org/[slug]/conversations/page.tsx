import Link from "next/link";
import { requireOrganizationAccess } from "@/lib/access";
import { listOrganizationConversations } from "@/domain/conversations/service";
import { fmtDateTime } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const metadata = { title: "Conversations" };
export const dynamic = "force-dynamic";

export default async function ConversationsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { organization } = await requireOrganizationAccess(slug);
  const rows = await listOrganizationConversations(organization.id);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Conversations</h1>
        <p className="mt-1 text-sm text-muted-foreground">Every chat your customers have had with the assistant, on your website and on WhatsApp.</p>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No conversations yet. They appear here as soon as a customer writes.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              <TableHead>Channel</TableHead>
              <TableHead>Last message</TableHead>
              <TableHead>Updated</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="font-medium">
                  <Link className="underline" href={`/org/${organization.slug}/conversations/${r.id}`}>
                    {r.customer}
                  </Link>
                </TableCell>
                <TableCell>
                  <Badge variant="secondary">{r.channel === "whatsapp" ? "WhatsApp" : "Website"}</Badge>
                </TableCell>
                <TableCell className="max-w-xs truncate text-muted-foreground">{r.lastMessage ?? "—"}</TableCell>
                <TableCell className="whitespace-nowrap">{fmtDateTime(r.updatedAt)}</TableCell>
                <TableCell>{r.undelivered > 0 ? <Badge variant="outline">{r.undelivered} not delivered</Badge> : null}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
