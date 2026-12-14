import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { requireOrganizationAccess } from "@/lib/access";
import { getOrganizationAgent } from "@/domain/organizations/service";
import { AgentTabs } from "@/components/organization/agent-tabs";

export default async function OrganizationAgentLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string; agent: string }>;
}) {
  const { slug, agent } = await params;
  const { access, organization } = await requireOrganizationAccess(slug);
  const def = await getOrganizationAgent(organization.id, agent, { admin: access.role === "admin" });
  if (!def) notFound();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{def.name}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{def.description}</p>
      </div>
      <AgentTabs base={`/org/${organization.slug}/agents/${def.ui.slug}`} />
      {children}
    </div>
  );
}
