import { redirect } from "next/navigation";
import { requirePersonalAppAccess } from "@/lib/access";

/** The Business menu has no page of its own: the admin lands on Organizations, the demo account on Opportunities. */
export default async function BusinessIndex() {
  const { role } = await requirePersonalAppAccess();
  redirect(role === "admin" ? "/business/organizations" : "/business/opportunities");
}
