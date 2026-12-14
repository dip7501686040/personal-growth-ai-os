"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { templateAction, type TemplateActionState } from "@/app/(app)/business/automations/templates/actions";

/** Submit a template to Meta, or ask Meta where it stands. */
export function TemplateRowActions({ templateKey, status }: { templateKey: string; status: string }) {
  const [state, action, pending] = useActionState<TemplateActionState, FormData>(templateAction, null);
  const canSubmit = status === "draft" || status === "rejected" || status === "disabled";
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="key" value={templateKey} />
      <div className="flex gap-2">
        {canSubmit && (
          <Button type="submit" name="intent" value="submit" size="sm" disabled={pending}>
            Submit to Meta
          </Button>
        )}
        <Button type="submit" name="intent" value="refresh" size="sm" variant="outline" disabled={pending}>
          Check status
        </Button>
      </div>
      {state && <p className={`max-w-xs text-right text-xs ${state.ok ? "text-muted-foreground" : "text-destructive"}`}>{state.message}</p>}
    </form>
  );
}
