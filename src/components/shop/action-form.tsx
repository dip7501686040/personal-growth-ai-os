"use client";

import { useActionState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

type State = { ok: boolean; message: string } | null;

/** A form around a server action that shows its success or error message. */
export function ActionForm({
  action,
  slug,
  label,
  pendingLabel = "Saving…",
  variant = "default",
  size = "default",
  className,
  hidden,
  children,
}: {
  action: (prev: State, fd: FormData) => Promise<State>;
  slug: string;
  label: string;
  pendingLabel?: string;
  variant?: "default" | "outline" | "secondary" | "destructive" | "ghost";
  size?: "default" | "sm";
  className?: string;
  hidden?: Record<string, string>;
  children?: ReactNode;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form action={formAction} className={className}>
      <input type="hidden" name="slug" value={slug} />
      {hidden && Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      <div className="flex items-center gap-3">
        <Button type="submit" variant={variant} size={size} disabled={pending}>
          {pending ? pendingLabel : label}
        </Button>
        {state && <p className={state.ok ? "text-sm text-muted-foreground" : "text-sm text-destructive"}>{state.message}</p>}
      </div>
    </form>
  );
}
