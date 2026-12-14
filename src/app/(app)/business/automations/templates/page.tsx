import Link from "next/link";
import { requireAdmin } from "@/lib/access";
import { env } from "@/lib/env";
import { listTemplates } from "@/domain/whatsapp/templates";
import { TemplateRowActions } from "@/components/automation/template-row-actions";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const metadata = { title: "WhatsApp templates" };
export const dynamic = "force-dynamic";

const LABEL = { draft: "Not submitted", pending: "Waiting for Meta", approved: "Approved", rejected: "Rejected", paused: "Paused", disabled: "Disabled" } as const;

export default async function TemplatesPage() {
  await requireAdmin();
  const templates = await listTemplates();
  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/business/automations" className="text-sm underline text-muted-foreground">
          ← All WhatsApp automations
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">WhatsApp message templates</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          WhatsApp only lets a business send free text within 24 hours of the customer&apos;s last message. Later, only a template Meta has approved may be sent. These are the
          platform&apos;s fixed messages for an owner&apos;s decision on a booking or order; submit them once and Meta approves each (utility templates are often approved in minutes).
          Until a template is approved, a decision that arrives after the 24 hours is not delivered to the customer on WhatsApp.
        </p>
      </div>
      {!env.WHATSAPP_WABA_ID && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <span className="font-mono">WHATSAPP_WABA_ID</span> is not set, so templates can&apos;t be submitted. Add your WhatsApp Business Account id (Meta → API Setup) to the environment.
        </div>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Template</TableHead>
            <TableHead>Text ({"{{1}}"} = business name…)</TableHead>
            <TableHead>Status</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {templates.map((t) => (
            <TableRow key={t.key}>
              <TableCell className="align-top">
                <p className="font-medium">{t.label}</p>
                <p className="font-mono text-xs text-muted-foreground">{t.key}</p>
              </TableCell>
              <TableCell className="max-w-md whitespace-normal align-top text-sm text-muted-foreground">{t.body}</TableCell>
              <TableCell className="align-top">
                <Badge variant={t.status === "approved" ? "secondary" : "outline"}>{LABEL[t.status]}</Badge>
                {t.reason && <p className="mt-1 text-xs text-destructive">{t.reason}</p>}
              </TableCell>
              <TableCell className="align-top">
                <TemplateRowActions templateKey={t.key} status={t.status} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-xs text-muted-foreground">
        Also subscribe your Meta app to the <span className="font-mono">message_template_status_update</span> and <span className="font-mono">phone_number_name_update</span> webhook fields,
        so approvals arrive by themselves. “Check status” asks Meta directly if one was missed.
      </p>
    </div>
  );
}
