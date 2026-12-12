import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublicShop, pickAgent } from "@/domain/shops/public";
import { PublicChat } from "@/components/shop/public-chat";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string; agent: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const found = await getPublicShop(slug);
  return found ? { title: `${found.shop.name} — chat`, robots: { index: false } } : {};
}

export default async function PublicShopAgentPage({ params }: { params: Promise<{ slug: string; agent: string }> }) {
  const { slug, agent } = await params;
  const found = await getPublicShop(slug);
  if (!found) notFound();
  const def = pickAgent(found, agent);
  if (!def) notFound();
  return <PublicChat slug={slug} found={found} def={def} />;
}
