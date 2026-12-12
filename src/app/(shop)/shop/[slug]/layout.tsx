import type { ReactNode } from "react";
import { requireShopAccess } from "@/lib/access";
import { listShopAgentDefs } from "@/domain/shops/service";
import { ShopNav } from "@/components/shop/shop-nav";

export default async function ShopLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { access, shop, membership } = await requireShopAccess(slug);
  const agents = await listShopAgentDefs(shop.id, { includeDisabled: access.role === "admin" });

  return (
    <div className="flex min-h-svh flex-col bg-background md:flex-row">
      <ShopNav
        shopSlug={shop.slug}
        shopName={shop.name}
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
