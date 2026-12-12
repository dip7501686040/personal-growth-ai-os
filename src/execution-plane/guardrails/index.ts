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
  effect: "booking_created" | "booking_rescheduled" | "booking_cancelled" | "booking_status";
  /** The booking exists but is waiting for the owner. */
  pending: boolean;
};

const CLAIM_CONFIRMED =
  /\b(?:is|are|has been|have been|now|been|got)\s+(?:now\s+)?(?:booked|confirmed|scheduled)\b|\bi(?:'ve| have)\s+(?:booked|scheduled|confirmed)\b|\byou(?:'re| are)\s+(?:all set|booked|confirmed)\b|\bbooking (?:is )?confirmed\b/i;
const CLAIM_CANCELLED = /\b(?:has been|have been|is now|i(?:'ve| have))\s+cancell?ed\b|\bcancell?ed (?:your|the) (?:booking|appointment)\b/i;
const CLAIM_MOVED = /\b(?:has been|have been|is now|i(?:'ve| have))\s+(?:rescheduled|moved|changed)\b/i;

/**
 * The model's reply may only say a booking was made, moved or cancelled if a tool
 * actually did it in this run — otherwise a customer would turn up for nothing.
 */
export function policyCheck(reply: string, effects: ToolEffect[]): { ok: true } | { ok: false; problem: string } {
  const has = (e: ToolEffect["effect"]) => effects.some((x) => x.effect === e);
  const settled = (e: ToolEffect["effect"]) => effects.some((x) => x.effect === e && !x.pending);
  if (CLAIM_CONFIRMED.test(reply) && !settled("booking_created") && !settled("booking_rescheduled") && !has("booking_status")) {
    return {
      ok: false,
      problem: effects.some((x) => x.pending)
        ? "You said the booking is confirmed, but it is still waiting for the shop's approval. Say the request was received and the shop will confirm."
        : "You said a booking is confirmed but no tool made one in this conversation turn. Only state what a tool returned.",
    };
  }
  if (CLAIM_CANCELLED.test(reply) && !has("booking_cancelled")) {
    return { ok: false, problem: "You said a booking was cancelled but cancel_booking has not succeeded. Only state what a tool returned." };
  }
  if (CLAIM_MOVED.test(reply) && !has("booking_rescheduled")) {
    return { ok: false, problem: "You said a booking was moved but reschedule_booking has not succeeded. Only state what a tool returned." };
  }
  return { ok: true };
}

/* ── input limits for a customer message ───────────────────────────── */

export const MAX_MESSAGE_CHARS = 600;
