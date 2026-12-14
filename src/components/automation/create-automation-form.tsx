"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { createAutomationAction, type AutomationFormState } from "@/app/(app)/business/automations/actions";

export function CreateAutomationForm({ organizations }: { organizations: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState<AutomationFormState, FormData>(createAutomationAction, null);
  return (
    <form action={action} className="grid gap-4 sm:grid-cols-3">
      <div className="flex flex-col gap-2">
        <Label htmlFor="organizationId">Organization</Label>
        <NativeSelect id="organizationId" name="organizationId" required defaultValue="">
          <option value="" disabled>
            Choose…
          </option>
          {organizations.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="name">Name</Label>
        <Input id="name" name="name" placeholder="Book on WhatsApp" required maxLength={80} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="kind">Type</Label>
        <NativeSelect id="kind" name="kind" defaultValue="agent">
          <option value="agent">An agent answers on WhatsApp</option>
          <option value="task">Another task (reminders, broadcasts…)</option>
        </NativeSelect>
      </div>
      <div className="flex items-center gap-3 sm:col-span-3">
        <Button type="submit" disabled={pending || organizations.length === 0}>
          {pending ? "Creating…" : "Create automation"}
        </Button>
        {organizations.length === 0 && <p className="text-sm text-muted-foreground">Create an organization first.</p>}
        {state && !state.ok && <p className="text-sm text-destructive">{state.message}</p>}
      </div>
    </form>
  );
}
