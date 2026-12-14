"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createOrganizationAction, type OrganizationFormState } from "@/app/(app)/business/organizations/actions";

export function CreateOrganizationForm() {
  const [state, action, pending] = useActionState<OrganizationFormState, FormData>(createOrganizationAction, null);
  return (
    <form action={action} className="grid gap-4 sm:grid-cols-2">
      <div className="flex flex-col gap-2">
        <Label htmlFor="name">Organization name</Label>
        <Input id="name" name="name" placeholder="Raju Salon" required />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="slug">Link name (optional)</Label>
        <Input id="slug" name="slug" placeholder="raju-salon" />
      </div>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Label htmlFor="ownerEmail">Owner&apos;s email (optional — they can sign in with a magic link)</Label>
        <Input id="ownerEmail" name="ownerEmail" type="email" placeholder="owner@example.com" />
      </div>
      <div className="flex items-center gap-3 sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Creating…" : "Create organization"}
        </Button>
        {state && !state.ok && <p className="text-sm text-destructive">{state.message}</p>}
      </div>
    </form>
  );
}
