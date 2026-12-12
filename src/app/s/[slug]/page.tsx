import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { getPublicShop } from "@/domain/shops/public";
import { listConversation } from "@/execution-plane/graph/chat";
import { ChatWidget } from "@/components/shop/chat-widget";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const found = await getPublicShop((await params).slug);
  return found ? { title: `${found.shop.name} — chat & book`, robots: { index: false } } : {};
}

export default async function PublicShopPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const found = await getPublicShop(slug);
  if (!found) notFound();

  const token = (await cookies()).get(`sc_${slug}`)?.value;
  const rows = token ? await listConversation(found.shop, token) : [];
  const initial = rows.flatMap((m) => (m.role === "customer" || m.role === "agent" || m.role === "owner" ? [{ id: m.id, role: m.role, content: m.content }] : []));

  return <ChatWidget slug={slug} shopName={found.shop.name} greeting={found.greeting} initial={initial} />;
}
