import type { ReactNode } from "react";
import { requireOrganizationAccess } from "@/lib/access";
import { listOrganizationAgentDefs } from "@/domain/organizations/service";
import { OrganizationNav } from "@/components/organization/organization-nav";

export default async function OrganizationLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { access, organization, membership } = await requireOrganizationAccess(slug);
  const agents = await listOrganizationAgentDefs(organization.id, { includeDisabled: access.role === "admin" });

  return (
    <div className="flex min-h-svh flex-col bg-background md:flex-row">
      <OrganizationNav
        organizationSlug={organization.slug}
        organizationName={organization.name}
        email={access.user.email ?? ""}
        agents={agents.map((a) => ({ slug: a.ui.slug, label: a.ui.label }))}
        adminView={access.role === "admin"}
        canManage={access.role === "admin" || membership?.role === "owner"}
      />
      <main className="min-w-0 flex-1 overflow-x-hidden px-4 py-6 md:px-8 md:py-8">
        <div className="mx-auto w-full max-w-5xl">{children}</div>
      </main>
    </div>
  );
}
