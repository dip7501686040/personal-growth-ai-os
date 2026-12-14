import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublicOrganization, pickAgent } from "@/domain/organizations/public";
import { parseWebsiteConfig } from "@/domain/websites/config";
import { loadSiteData } from "@/domain/websites/site-data";
import { PublicChat } from "@/components/organization/public-chat";
import { Site } from "@/components/website/site";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string; agent: string }>; searchParams: Promise<{ embed?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug, agent } = await params;
  const found = await getPublicOrganization(slug);
  const def = found && pickAgent(found, agent);
  const site = def && found.sites.find((w) => w.agentId === def.id);
  if (!found || !site) return {};
  const config = parseWebsiteConfig(site.config);
  return { title: config.siteName || found.organization.name, description: config.tagline || undefined };
}

/** One organization's website for one agent (e.g. its booking site). `?embed=1` is the chat on its own, for the widget. */
export default async function PublicWebsitePage({ params, searchParams }: Props) {
  const [{ slug, agent }, { embed }] = await Promise.all([params, searchParams]);
  const found = await getPublicOrganization(slug);
  if (!found) notFound();
  const def = pickAgent(found, agent);
  const website = def && found.sites.find((w) => w.agentId === def.id);
  if (!def || !website) notFound();

  if (embed) return <PublicChat slug={slug} found={found} def={def} />;
  const data = await loadSiteData(found.organization, def.id);
  return (
    <Site
      organizationName={found.organization.name}
      agentId={def.id}
      config={parseWebsiteConfig(website.config)}
      data={data}
      chat={<PublicChat slug={slug} found={found} def={def} layout="panel" />}
    />
  );
}
