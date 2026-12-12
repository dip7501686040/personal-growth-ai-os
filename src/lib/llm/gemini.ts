import { z } from "zod";
import { toGeminiSchema } from "./schema";
import {
  LlmError,
  type GenerateOptions,
  type GenerateResult,
  type GenerateStructuredOptions,
  type GenerateStructuredResult,
  type LLMProvider,
} from "./types";

const BASE = "https://generativelanguage.googleapis.com/v1beta";

/** Strip ```json … ``` fences if the model adds them despite JSON mode. */
function stripFences(s: string): string {
  const m = s.match(/^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/);
  return m ? m[1] : s;
}

/**
 * Best-effort recovery of a JSON object from model text: fences, prose around the object,
 * and raw newlines/tabs inside string values (a common slip) are all repaired.
 */
export function parseModelJson(text: string): unknown {
  const attempts: string[] = [stripFences(text).trim()];
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a >= 0 && b > a) attempts.push(text.slice(a, b + 1));
  for (const t of attempts) {
    for (const candidate of [t, escapeControlCharsInStrings(t)]) {
      try {
        return JSON.parse(candidate);
      } catch {
        /* try the next repair */
      }
    }
  }
  throw new SyntaxError("not JSON");
}

function escapeControlCharsInStrings(t: string): string {
  let out = "";
  let inStr = false;
  let esc = false;
  for (const ch of t) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      else if (ch === "\n") { out += "\\n"; continue; }
      else if (ch === "\r") continue;
      else if (ch === "\t") { out += "\\t"; continue; }
    } else if (ch === '"') inStr = true;
    out += ch;
  }
  return out;
}

interface GeminiResponse {
  candidates?: {
    content?: { parts?: { text?: string }[] };
    finishReason?: string;
  }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
  error?: { message?: string };
}

export class GeminiProvider implements LLMProvider {
  readonly name = "gemini" as const;

  constructor(private readonly apiKey: string) {}

  private async call(
    model: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ text: string; usage: GenerateResult["usage"]; finishReason?: string }> {
    const res = await fetch(`${BASE}/models/${model}:generateContent`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": this.apiKey,
      },
      body: JSON.stringify(body),
      signal,
    });

    const json = (await res.json().catch(() => ({}))) as GeminiResponse;
    if (!res.ok) {
      throw new LlmError(
        json.error?.message ?? `Gemini HTTP ${res.status}`,
        "gemini",
        res.status,
      );
    }

    const text = json.candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? "")
      .join("")
      .trim();
    if (!text) {
      throw new LlmError(
        `Gemini returned no text (finishReason: ${json.candidates?.[0]?.finishReason ?? "unknown"})`,
        "gemini",
      );
    }

    return {
      text,
      finishReason: json.candidates?.[0]?.finishReason,
      usage: {
        inputTokens: json.usageMetadata?.promptTokenCount ?? null,
        outputTokens: json.usageMetadata?.candidatesTokenCount ?? null,
      },
    };
  }

  async generate(opts: GenerateOptions): Promise<GenerateResult> {
    return this.call(
      opts.model,
      {
        ...(opts.system
          ? { system_instruction: { parts: [{ text: opts.system }] } }
          : {}),
        contents: [{ role: "user", parts: [{ text: opts.prompt }] }],
        generationConfig: {
          temperature: opts.temperature ?? 0.4,
          maxOutputTokens: opts.maxOutputTokens ?? 4096,
          thinkingConfig: { thinkingLevel: opts.thinkingLevel ?? "low" },
        },
      },
      opts.signal,
    );
  }

  async generateStructured<T>(
    opts: GenerateStructuredOptions<T>,
  ): Promise<GenerateStructuredResult<T>> {
    // JSON mode + schema-in-prompt, NOT responseSchema: with Gemini 3 the
    // strict `responseSchema` path adds ~50s of latency. We validate the
    // result with Zod below, which is the real enforcement.
    const schemaHint = `Respond with a single JSON object, no markdown fences, matching this JSON schema:\n${JSON.stringify(
      toGeminiSchema(opts.schema),
    )}`;

    const request = (temperature: number) => ({
      ...(opts.system ? { system_instruction: { parts: [{ text: opts.system }] } } : {}),
      contents: [{ role: "user", parts: [{ text: `${opts.prompt}\n\n${schemaHint}` }] }],
      generationConfig: {
        temperature,
        maxOutputTokens: opts.maxOutputTokens ?? 4096,
        thinkingConfig: { thinkingLevel: opts.thinkingLevel ?? "low" },
        responseMimeType: "application/json",
      },
    });

    let call = await this.call(opts.model, request(opts.temperature ?? 0.3), opts.signal);
    let parsed: unknown;
    try {
      parsed = parseModelJson(call.text);
    } catch {
      // One retry, cooler: an occasional malformed or truncated reply is usually a one-off.
      call = await this.call(opts.model, request(0), opts.signal);
      try {
        parsed = parseModelJson(call.text);
      } catch {
        throw new LlmError(
          `Gemini structured output was not valid JSON (finishReason: ${call.finishReason ?? "unknown"}, ${call.text.length} chars, starts: ${JSON.stringify(call.text.slice(0, 80))})`,
          "gemini",
        );
      }
    }
    const { text, usage } = call;
    const result = opts.schema.safeParse(parsed);
    if (!result.success) {
      throw new LlmError(
        `Gemini output failed schema validation: ${z.prettifyError(result.error)}`,
        "gemini",
      );
    }
    return { data: result.data, raw: text, usage };
  }
}
