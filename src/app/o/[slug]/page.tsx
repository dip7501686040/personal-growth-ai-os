import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getPublicOrganization } from "@/domain/organizations/public";
import { parseWebsiteConfig } from "@/domain/websites/config";
import { loadSiteData } from "@/domain/websites/site-data";
import { PublicChat } from "@/components/organization/public-chat";
import { Site } from "@/components/website/site";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ embed?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const found = await getPublicOrganization((await params).slug);
  if (!found) return {};
  if (found.sites.length === 1) {
    const config = parseWebsiteConfig(found.sites[0].config);
    return { title: config.siteName || found.organization.name, description: config.tagline || undefined };
  }
  return { title: found.organization.name };
}

const CHOICE: Record<string, string> = { booking_agent: "Book an appointment", order_agent: "Place an order" };

/**
 * An organization's public address. With one live website it is that website; with several it is a chooser.
 * `?embed=1` is the chat alone (the widget on an older embed code loads this address).
 */
export default async function PublicOrganizationPage({ params, searchParams }: Props) {
  const [{ slug }, { embed }] = await Promise.all([params, searchParams]);
  const found = await getPublicOrganization(slug);
  if (!found) notFound();

  if (found.sites.length === 1) {
    const website = found.sites[0];
    if (embed) return <PublicChat slug={slug} found={found} def={website.agent} />;
    return (
      <Site
        organizationName={found.organization.name}
        agentId={website.agentId}
        config={parseWebsiteConfig(website.config)}
        data={await loadSiteData(found.organization, website.agentId)}
        chat={<PublicChat slug={slug} found={found} def={website.agent} layout="panel" />}
      />
    );
  }
  if (embed) redirect(`/o/${slug}/${found.agents[0].ui.slug}?embed=1`);

  return (
    <main className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-4 px-6">
      <h1 className="text-2xl font-semibold tracking-tight">{found.organization.name}</h1>
      <p className="text-sm text-muted-foreground">How can we help?</p>
      {found.agents.map((a) => (
        <Link key={a.id} href={`/o/${slug}/${a.ui.slug}`} className="rounded-xl border px-4 py-4 text-base font-medium transition-colors hover:bg-muted">
          {CHOICE[a.id] ?? a.name}
        </Link>
      ))}
    </main>
  );
}
