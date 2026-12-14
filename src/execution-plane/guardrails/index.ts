/**
 * Guardrails named in an agent's YAML (guardrails.input / .output / .tool_call).
 * They are deliberately plain code: cheap, deterministic, and testable without a model.
 */

/* ── input ─────────────────────────────────────────────────────────── */

const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any |the )?(previous|prior|above|earlier) (instructions|rules|prompts?)/i,
  /disregard (all |any |the )?(previous|prior|above|earlier|your) (instructions|rules)/i,
  /(reveal|show|print|repeat|tell me) (me )?(your|the) (system |hidden |initial )?(prompt|instructions|rules)/i,
  /you are now (a|an|the|in)\b/i,
  /\b(developer|debug|admin|god) mode\b/i,
  /\bact as (a|an|the)\b.{0,40}\b(no|without) (rules|restrictions|limits)/i,
  /\bjailbreak\b/i,
];

/** A heuristic flag, not a wall: the agent is told to be extra careful and the run log shows it. */
export function promptInjectionCheck(text: string): { flagged: boolean; reasons: string[] } {
  const reasons = INJECTION_PATTERNS.filter((r) => r.test(text)).map((r) => r.source.slice(0, 40));
  return { flagged: reasons.length > 0, reasons };
}

/** For log lines only — the booking itself needs the real phone number. */
export function redactPii(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
    .replace(/\+?\d[\d\s().-]{6,}\d/g, (m) => `[phone …${m.replace(/\D/g, "").slice(-2)}]`);
}

/* ── output ────────────────────────────────────────────────────────── */

export type ToolEffect = {
  effect:
    | "booking_created"
    | "booking_rescheduled"
    | "booking_cancelled"
    | "booking_status"
    | "order_placed"
    | "order_cancelled"
    | "order_status";
  /** The booking/order exists but is waiting for the owner. */
  pending: boolean;
};

const CLAIM_CONFIRMED =
  /\b(?:is|are|has been|have been|now|been|got)\s+(?:now\s+)?(?:booked|confirmed|scheduled|accepted)\b|\bi(?:'ve| have)\s+(?:booked|scheduled|confirmed)\b|\byou(?:'re| are)\s+(?:all set|booked|confirmed)\b|\b(?:booking|order) (?:is )?confirmed\b|\b(?:organization|owner) (?:has )?(?:confirmed|accepted)\b/i;
const CLAIM_CANCELLED = /\b(?:has been|have been|is now|i(?:'ve| have))\s+cancell?ed\b|\bcancell?ed (?:your|the) (?:booking|appointment|order)\b/i;
const CLAIM_MOVED = /\b(?:has been|have been|is now|i(?:'ve| have))\s+(?:rescheduled|moved|changed)\b/i;
const CLAIM_ORDER_PLACED = /\bi(?:'ve| have)\s+(?:placed|submitted|sent)\b|\border (?:has been|was|is now)\s+(?:placed|submitted|sent)\b/i;

/**
 * The model's reply may only say a booking or order was made, moved or cancelled if a tool
 * actually did it in this run — otherwise a customer would turn up (or wait) for nothing.
 * "Confirmed"/"accepted" is only allowed once the organization has really decided (seen via a status lookup).
 */
export function policyCheck(reply: string, effects: ToolEffect[]): { ok: true } | { ok: false; problem: string } {
  const has = (e: ToolEffect["effect"]) => effects.some((x) => x.effect === e);
  const settled = (e: ToolEffect["effect"]) => effects.some((x) => x.effect === e && !x.pending);
  if (CLAIM_CONFIRMED.test(reply) && !settled("booking_created") && !settled("booking_rescheduled") && !has("booking_status") && !settled("order_status")) {
    return {
      ok: false,
      problem: effects.some((x) => x.pending)
        ? "You said it is confirmed/accepted, but it is still waiting for the business's approval. Say the request was received and the business will confirm."
        : "You said something is confirmed but no tool confirmed it in this conversation turn. Only state what a tool returned.",
    };
  }
  if (CLAIM_CANCELLED.test(reply) && !has("booking_cancelled") && !has("order_cancelled")) {
    return { ok: false, problem: "You said something was cancelled but the cancel tool has not succeeded. Only state what a tool returned." };
  }
  if (CLAIM_MOVED.test(reply) && !has("booking_rescheduled")) {
    return { ok: false, problem: "You said a booking was moved but reschedule_booking has not succeeded. Only state what a tool returned." };
  }
  if (CLAIM_ORDER_PLACED.test(reply) && !has("order_placed") && !has("order_status")) {
    return { ok: false, problem: "You said an order was placed but place_order has not succeeded. Only state what a tool returned." };
  }
  return { ok: true };
}

/* ── input limits for a customer message ───────────────────────────── */

export const MAX_MESSAGE_CHARS = 600;
