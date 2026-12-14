import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublicOrganization, pickAgent } from "@/domain/organizations/public";
import { PublicChat } from "@/components/organization/public-chat";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Chat", robots: { index: false } };

/** The chat on its own, without the website around it — what the widget on a customer's own site frames. */
export default async function PublicChatOnlyPage({ params }: { params: Promise<{ slug: string; agent: string }> }) {
  const { slug, agent } = await params;
  const found = await getPublicOrganization(slug);
  if (!found) notFound();
  const def = pickAgent(found, agent);
  if (!def) notFound();
  return <PublicChat slug={slug} found={found} def={def} />;
}
