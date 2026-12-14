import { notFound } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/lib/access";
import { getWebsite } from "@/domain/websites/service";
import { parseWebsiteConfig } from "@/domain/websites/config";
import { loadSiteData } from "@/domain/websites/site-data";
import { db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { Site } from "@/components/website/site";

export const metadata = { title: "Website preview", robots: { index: false } };

/** The website as customers will see it, whatever its status. The chat is off here; it needs the site to be live. */
export default async function WebsitePreviewPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const site = await getWebsite(id.data);
  if (!site) notFound();
  const [organization] = await db.select().from(organizations).where(eq(organizations.id, site.organizationId)).limit(1);
  if (!organization) notFound();
  return (
    <Site
      organizationName={organization.name}
      agentId={site.agentId}
      config={parseWebsiteConfig(site.config)}
      data={await loadSiteData(organization, site.agentId)}
      chat={null}
      banner={
        <p className="bg-amber-500/15 px-4 py-2 text-center text-sm text-amber-800 dark:text-amber-300">
          Preview — this website is {site.status}. {site.status === "live" ? "" : "Customers can't see it until you make it live."}
        </p>
      }
    />
  );
}
