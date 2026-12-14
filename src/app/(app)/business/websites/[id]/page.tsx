import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@/lib/access";
import { env } from "@/lib/env";
import { getWebsite } from "@/domain/websites/service";
import { copyFor, parseWebsiteConfig } from "@/domain/websites/config";
import { removeWebsiteAction, setWebsiteStatusAction } from "../actions";
import { WebsiteForm } from "@/components/website/website-form";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Website" };

export default async function WebsiteDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const site = await getWebsite(id.data);
  if (!site) notFound();
  const config = parseWebsiteConfig(site.config);
  const publicPath = `/o/${site.organization.slug}/${site.agent.ui.slug}`;

  const statusButton = (status: "draft" | "live" | "paused", label: string, primary = false) => (
    <form action={setWebsiteStatusAction}>
      <input type="hidden" name="websiteId" value={site.id} />
      <input type="hidden" name="status" value={status} />
      <Button type="submit" size="sm" variant={primary ? "default" : "outline"}>
        {label}
      </Button>
    </form>
  );

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link href="/business/websites" className="text-sm underline text-muted-foreground">
          ← All websites
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{config.siteName || site.organization.name}</h1>
          <Badge variant={site.status === "live" ? "secondary" : "outline"}>{site.status}</Badge>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          {site.agent.name} for{" "}
          <Link className="underline" href={`/business/organizations/${site.organization.slug}`}>
            {site.organization.name}
          </Link>
          {site.status === "live" && (
            <>
              {" "}
              · public address{" "}
              <a className="font-mono underline" href={publicPath} target="_blank" rel="noreferrer">
                {env.APP_URL}
                {publicPath}
              </a>
            </>
          )}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Status</CardTitle>
          <CardDescription>
            A draft is only visible here, in the preview. Live puts the website and its customer chat online. Paused takes both offline; the owner keeps
            their bookings and orders.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Link href={`/business/websites/${site.id}/preview`} target="_blank" className={buttonVariants({ variant: "outline", size: "sm" })}>
            Preview
          </Link>
          {site.status !== "live" && statusButton("live", "Make live", true)}
          {site.status === "live" && statusButton("paused", "Pause")}
          {site.status === "paused" && statusButton("draft", "Back to draft")}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Customise</CardTitle>
          <CardDescription>
            Starts from the common {site.agent.name.toLowerCase()} website. Services, hours and menu come from the organization&apos;s own Setup, so
            they stay current without editing the site.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <WebsiteForm websiteId={site.id} config={config} organizationName={site.organization.name} defaultTagline={copyFor(site.agentId).tagline} />
        </CardContent>
      </Card>

      <Card className="border-destructive/40">
        <CardHeader>
          <CardTitle>Remove agent from this organization</CardTitle>
          <CardDescription>
            Deletes this website and unassigns the agent. Past bookings, orders and chats stay with the organization. To keep the website but take it
            offline, use Pause.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={removeWebsiteAction}>
            <input type="hidden" name="websiteId" value={site.id} />
            <Button type="submit" variant="destructive" size="sm">
              Remove website
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
