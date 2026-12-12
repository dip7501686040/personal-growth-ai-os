import Link from "next/link";
import { requireAdmin } from "@/lib/access";
import { listAllShops } from "@/domain/shops/service";
import { CreateShopForm } from "@/components/shop/create-shop-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Shops & agents" };

export default async function ShopsPage() {
  await requireAdmin();
  const all = await listAllShops();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Shops &amp; agents</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Each shop gets its own chat link, its own agents and its own owner login. Shop owners only ever
          see their own shop.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>New shop</CardTitle>
          <CardDescription>Creates the shop and, if you give an email, invites its owner.</CardDescription>
        </CardHeader>
        <CardContent>
          <CreateShopForm />
        </CardContent>
      </Card>

      <div className="flex flex-col gap-3">
        {all.length === 0 && <p className="text-sm text-muted-foreground">No shops yet.</p>}
        {all.map((s) => (
          <Link key={s.id} href={`/business/shops/${s.slug}`} className="rounded-md border p-4 hover:bg-accent">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">{s.name}</p>
              <Badge variant={s.status === "active" ? "secondary" : "outline"}>{s.status}</Badge>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              /s/{s.slug} · {s.agents.length ? s.agents.join(", ") : "no agents"} · {s.members} member
              {s.members === 1 ? "" : "s"}
              {s.invites > 0 ? ` · ${s.invites} invited` : ""}
            </p>
          </Link>
        ))}
      </div>
    </div>
  );
}
