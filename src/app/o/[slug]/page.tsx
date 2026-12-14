import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPublicOrganization } from "@/domain/organizations/public";
import { PublicChat } from "@/components/organization/public-chat";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const found = await getPublicOrganization((await params).slug);
  return found ? { title: `${found.organization.name} — chat`, robots: { index: false } } : {};
}

const CHOICE: Record<string, string> = { booking_agent: "Book an appointment", order_agent: "Place an order" };

export default async function PublicOrganizationPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const found = await getPublicOrganization(slug);
  if (!found) notFound();

  if (found.agents.length === 1) return <PublicChat slug={slug} found={found} def={found.agents[0]} />;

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
