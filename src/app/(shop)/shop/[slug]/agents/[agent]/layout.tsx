import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { requireShopAccess } from "@/lib/access";
import { getShopAgent } from "@/domain/shops/service";
import { AgentTabs } from "@/components/shop/agent-tabs";

export default async function ShopAgentLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string; agent: string }>;
}) {
  const { slug, agent } = await params;
  const { access, shop } = await requireShopAccess(slug);
  const def = await getShopAgent(shop.id, agent, { admin: access.role === "admin" });
  if (!def) notFound();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{def.name}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{def.description}</p>
      </div>
      <AgentTabs base={`/shop/${shop.slug}/agents/${def.ui.slug}`} />
      {children}
    </div>
  );
}
