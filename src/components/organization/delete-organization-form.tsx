"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { deleteOrganizationAction } from "@/app/(app)/business/organizations/actions";

/** The button stays disabled until the organization's exact name is typed. The server checks it again. */
export function DeleteOrganizationForm({ organizationId, name }: { organizationId: string; name: string }) {
  const [typed, setTyped] = useState("");
  return (
    <form action={deleteOrganizationAction} className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="organizationId" value={organizationId} />
      <label className="flex flex-col gap-1 text-sm">
        Type <span className="font-mono font-medium">{name}</span> to confirm
        <Input name="confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className="w-64" />
      </label>
      <Button type="submit" variant="destructive" size="sm" disabled={typed.trim() !== name}>
        Delete organization
      </Button>
    </form>
  );
}
