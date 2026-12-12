import { cookies } from "next/headers";
import type { AgentDefinition } from "@/control-plane/schema";
import type { PublicShop } from "@/domain/shops/public";
import { greetingFor } from "@/domain/shops/public";
import { listConversation, type ChatAgentId } from "@/execution-plane/graph/chat";
import { ChatWidget } from "@/components/shop/chat-widget";

const SUBTITLE: Record<string, string> = {
  booking_agent: "Chat with our assistant · bookings are confirmed by the shop",
  order_agent: "Chat with our assistant · orders are accepted by the shop",
};

/** Server component: loads this browser's conversation and renders the chat for one agent. */
export async function PublicChat({ slug, found, def }: { slug: string; found: PublicShop; def: AgentDefinition }) {
  const token = (await cookies()).get(`sc_${slug}`)?.value;
  const rows = token ? await listConversation(found.shop, token, undefined, def.id as ChatAgentId) : [];
  const initial = rows.flatMap((m) => (m.role === "customer" || m.role === "agent" || m.role === "owner" ? [{ id: m.id, role: m.role, content: m.content }] : []));
  return (
    <ChatWidget
      slug={slug}
      agent={def.ui.slug}
      shopName={found.shop.name}
      subtitle={SUBTITLE[def.id] ?? "Chat with our assistant"}
      greeting={greetingFor(found.shop, def)}
      initial={initial}
    />
  );
}
