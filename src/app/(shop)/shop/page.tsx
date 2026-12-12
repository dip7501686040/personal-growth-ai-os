import { redirect } from "next/navigation";
import { homeFor, requireAccess } from "@/lib/access";

/** /shop → the owner's shop, or the shop list for the admin. */
export default async function ShopIndex() {
  const a = await requireAccess();
  if (a.role === "admin") redirect("/business/shops");
  redirect(homeFor(a));
}
