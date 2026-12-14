import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublicOrganization, pickAgent } from "@/domain/organizations/public";
import { PublicChat } from "@/components/organization/public-chat";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string; agent: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const found = await getPublicOrganization(slug);
  return found ? { title: `${found.organization.name} — chat`, robots: { index: false } } : {};
}

export default async function PublicOrganizationAgentPage({ params }: { params: Promise<{ slug: string; agent: string }> }) {
  const { slug, agent } = await params;
  const found = await getPublicOrganization(slug);
  if (!found) notFound();
  const def = pickAgent(found, agent);
  if (!def) notFound();
  return <PublicChat slug={slug} found={found} def={def} />;
}
