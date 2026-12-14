import { redirect } from "next/navigation";
import { homeFor, requireAccess } from "@/lib/access";

/** /org → the owner's organization, or the organization list for the admin. */
export default async function OrganizationIndex() {
  const a = await requireAccess();
  if (a.role === "admin") redirect("/business/organizations");
  redirect(homeFor(a));
}
