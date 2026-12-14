import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireOrganizationAccess } from "@/lib/access";
import { getConversationDetail } from "@/domain/conversations/service";
import { fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { resendAction } from "../actions";

export const metadata = { title: "Conversation" };
export const dynamic = "force-dynamic";

const WHO = { customer: "Customer", agent: "Assistant", owner: "You" } as const;

export default async function ConversationPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const { access, organization, membership } = await requireOrganizationAccess(slug);
  const conv = await getConversationDetail(organization.id, id);
  if (!conv) notFound();
  const canResend = access.role === "admin" || membership?.role === "owner";
  const stuck = conv.messages.filter((m) => m.delivery === "failed" || m.delivery === "waiting").length;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href={`/org/${organization.slug}/conversations`} className="text-sm text-muted-foreground underline">
          ← All conversations
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">{conv.customer}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{conv.channel === "whatsapp" ? "WhatsApp" : "Website chat"}</p>
      </div>

      {stuck > 0 && canResend && (
        <form action={resendAction} className="flex items-center gap-3 rounded-md border p-3 text-sm">
          <input type="hidden" name="slug" value={organization.slug} />
          <input type="hidden" name="conversationId" value={conv.id} />
          <span>{stuck} reply(ies) did not reach the customer.</span>
          <Button type="submit" size="sm" variant="outline">
            Send again
          </Button>
        </form>
      )}

      <ol className="flex flex-col gap-3">
        {conv.messages.map((m) => (
          <li key={m.id} className={m.role === "customer" ? "flex flex-col items-start" : "flex flex-col items-end"}>
            <div className={`max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${m.role === "customer" ? "bg-muted" : "bg-primary/10"}`}>{m.content}</div>
            <p className="mt-1 text-xs text-muted-foreground">
              {WHO[m.role as keyof typeof WHO] ?? m.role} · {fmtDateTime(m.createdAt)}
              {m.delivery === "sent" && " · sent"}
              {m.delivery === "waiting" && " · waiting to send"}
              {m.delivery === "failed" && <span className="text-destructive"> · not sent{m.deliveryError ? `: ${m.deliveryError}` : ""}</span>}
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}
