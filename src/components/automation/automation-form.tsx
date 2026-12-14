"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { saveAutomationAction, type AutomationFormState } from "@/app/(app)/business/automations/actions";

export const AUTOMATION_STATUS_LABEL = { draft: "Planned", setup: "Testing", live: "Live", paused: "Paused" } as const;

type Props = {
  automation: { id: string; name: string; kind: "agent" | "task"; agentId: string | null; websiteId: string | null; phone: string; phoneNumberId: string | null; status: keyof typeof AUTOMATION_STATUS_LABEL; description: string };
  /** The organization's own agents and websites: the only things it may be linked to. */
  agents: { id: string; name: string }[];
  websites: { id: string; label: string }[];
};

export function AutomationForm({ automation: a, agents, websites }: Props) {
  const [state, action, pending] = useActionState<AutomationFormState, FormData>(saveAutomationAction, null);
  return (
    <form action={action} className="grid gap-4 sm:grid-cols-2">
      <input type="hidden" name="automationId" value={a.id} />
      <div className="flex flex-col gap-2">
        <Label htmlFor="name">Name</Label>
        <Input id="name" name="name" defaultValue={a.name} required maxLength={80} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="kind">Type</Label>
        <NativeSelect id="kind" name="kind" defaultValue={a.kind}>
          <option value="agent">An agent answers on WhatsApp</option>
          <option value="task">Another task</option>
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="agentId">Agent (for the agent type)</Label>
        <NativeSelect id="agentId" name="agentId" defaultValue={a.agentId ?? ""}>
          <option value="">— none —</option>
          {agents.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </NativeSelect>
        {agents.length === 0 && <p className="text-xs text-muted-foreground">This organization has no agent yet. Assign one under Business → Agents.</p>}
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="websiteId">Goes with website (optional)</Label>
        <NativeSelect id="websiteId" name="websiteId" defaultValue={a.websiteId ?? ""}>
          <option value="">— none —</option>
          {websites.map((w) => (
            <option key={w.id} value={w.id}>
              {w.label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="phone">WhatsApp number</Label>
        <Input id="phone" name="phone" defaultValue={a.phone} placeholder="+91 98765 43210" maxLength={40} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="phoneNumberId">Phone number ID (from Meta)</Label>
        <Input id="phoneNumberId" name="phoneNumberId" defaultValue={a.phoneNumberId ?? ""} placeholder="1098765432109876" inputMode="numeric" maxLength={20} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="status">Status</Label>
        <NativeSelect id="status" name="status" defaultValue={a.status}>
          {Object.entries(AUTOMATION_STATUS_LABEL).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Label htmlFor="description">What it does for this organization</Label>
        <Textarea id="description" name="description" defaultValue={a.description} maxLength={500} rows={3} />
      </div>
      <div className="flex items-center gap-3 sm:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save automation"}
        </Button>
        {state && <p className={state.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>{state.message}</p>}
      </div>
    </form>
  );
}
