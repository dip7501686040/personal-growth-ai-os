import { cookies } from "next/headers";
import type { AgentDefinition } from "@/control-plane/schema";
import type { PublicOrganization } from "@/domain/organizations/public";
import { greetingFor } from "@/domain/organizations/public";
import { listConversation, type ChatAgentId } from "@/execution-plane/graph/chat";
import { ChatWidget } from "@/components/organization/chat-widget";

const SUBTITLE: Record<string, string> = {
  booking_agent: "Chat with our assistant · bookings are confirmed by the business",
  order_agent: "Chat with our assistant · orders are accepted by the business",
};

/** Server component: loads this browser's conversation and renders the chat for one agent. */
export async function PublicChat({ slug, found, def, layout }: { slug: string; found: PublicOrganization; def: AgentDefinition; layout?: "page" | "panel" }) {
  const token = (await cookies()).get(`sc_${slug}`)?.value;
  const rows = token ? await listConversation(found.organization, token, undefined, def.id as ChatAgentId) : [];
  const initial = rows.flatMap((m) => (m.role === "customer" || m.role === "agent" || m.role === "owner" ? [{ id: m.id, role: m.role, content: m.content }] : []));
  return (
    <ChatWidget
      slug={slug}
      agent={def.ui.slug}
      organizationName={found.organization.name}
      subtitle={SUBTITLE[def.id] ?? "Chat with our assistant"}
      greeting={greetingFor(found.organization, def)}
      initial={initial}
      layout={layout}
    />
  );
}
