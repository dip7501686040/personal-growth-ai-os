import { ActionForm } from "./action-form";
import { decideBookingAction, decideOrderAction } from "@/app/(org)/org/[slug]/settings/actions";

const BUTTONS: Record<string, { decision: string; label: string; variant?: "default" | "outline" | "destructive" | "ghost" }[]> = {
  pending: [
    { decision: "approve", label: "Approve" },
    { decision: "reject", label: "Decline", variant: "outline" },
  ],
  confirmed: [
    { decision: "complete", label: "Done", variant: "outline" },
    { decision: "no_show", label: "No-show", variant: "ghost" },
    { decision: "cancel", label: "Cancel", variant: "ghost" },
  ],
};

/** What the organization can do with a booking in its current state. */
export function BookingActions({ slug, bookingId, status }: { slug: string; bookingId: string; status: string }) {
  const buttons = BUTTONS[status];
  if (!buttons) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {buttons.map((b) => (
        <ActionForm key={b.decision} action={decideBookingAction} slug={slug} label={b.label} pendingLabel="…" size="sm" variant={b.variant ?? "default"} hidden={{ bookingId, decision: b.decision }} />
      ))}
    </div>
  );
}

const ORDER_BUTTONS: Record<string, { decision: string; label: string; variant?: "default" | "outline" | "destructive" | "ghost" }[]> = {
  pending: [
    { decision: "accept", label: "Accept" },
    { decision: "reject", label: "Decline", variant: "outline" },
  ],
  accepted: [
    { decision: "ready", label: "Ready" },
    { decision: "complete", label: "Done", variant: "outline" },
    { decision: "cancel", label: "Cancel", variant: "ghost" },
  ],
  preparing: [
    { decision: "ready", label: "Ready" },
    { decision: "cancel", label: "Cancel", variant: "ghost" },
  ],
  ready: [
    { decision: "complete", label: "Done" },
    { decision: "cancel", label: "Cancel", variant: "ghost" },
  ],
};

/** What the organization can do with an order in its current state. */
export function OrderActions({ slug, orderId, status }: { slug: string; orderId: string; status: string }) {
  const buttons = ORDER_BUTTONS[status];
  if (!buttons) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {buttons.map((b) => (
        <ActionForm key={b.decision} action={decideOrderAction} slug={slug} label={b.label} pendingLabel="…" size="sm" variant={b.variant ?? "default"} hidden={{ orderId, decision: b.decision }} />
      ))}
    </div>
  );
}
