import Groq from "groq-sdk";

export const GROQ_MODEL = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";
export const GROQ_MODEL_FAST = process.env.GROQ_MODEL || "qwen/qwen3.8-27b";
export const GROQ_MODEL_BALANCED = "openai/gpt-oss-120b";

export const GROQ_FALLBACK_MODELS = Array.from(
  new Set([GROQ_MODEL, "openai/gpt-oss-120b", "openai/gpt-oss-20b"])
);

const PLACEHOLDER_RE = /^(your[-_]|paste[-_]|replace[-_]|sk-xxx|gsk_xxx|<)/i;

function cleanEnvKey(raw?: string): string {
  if (!raw) return "";
  return raw.trim().replace(/^["']|["']$/g, "").trim();
}

/**
 * Collects all configured, unique Groq API keys from:
 * groq_key_1 / GROQ_KEY_1, groq_key_2 / GROQ_KEY_2, groq_key_3 / GROQ_KEY_3,
 * GROQ_API_KEY, and optional comma-separated GROQ_API_KEYS.
 */
export function getConfiguredGroqKeys(): { label: string; apiKey: string }[] {
  const candidates: Array<{ label: string; raw?: string }> = [
    { label: "K1", raw: process.env.groq_key_1 || process.env.GROQ_KEY_1 },
    { label: "K2", raw: process.env.groq_key_2 || process.env.GROQ_KEY_2 },
    { label: "K3", raw: process.env.groq_key_3 || process.env.GROQ_KEY_3 },
    { label: "Default", raw: process.env.GROQ_API_KEY },
  ];

  if (process.env.GROQ_API_KEYS) {
    process.env.GROQ_API_KEYS.split(",").forEach((k, idx) => {
      candidates.push({ label: `Pool${idx + 1}`, raw: k });
    });
  }

  const seen = new Set<string>();
  const resolved: { label: string; apiKey: string }[] = [];

  for (const item of candidates) {
    const apiKey = cleanEnvKey(item.raw);
    if (!apiKey || apiKey.length < 12 || PLACEHOLDER_RE.test(apiKey)) continue;
    if (seen.has(apiKey)) continue;
    seen.add(apiKey);
    resolved.push({ label: item.label, apiKey });
  }

  return resolved;
}

const groqClientCache = new Map<string, Groq>();

function getGroqClient(apiKey: string): Groq {
  let client = groqClientCache.get(apiKey);
  if (!client) {
    client = new Groq({ apiKey });
    groqClientCache.set(apiKey, client);
  }
  return client;
}

// Track per-(key, model) cooldown timestamps to skip exhausted/rate-limited slots in 0ms
const slotCooldownUntil = new Map<string, number>();
let keyRoundRobinCounter = 0;

export function getGroqModelParams(modelId: string): Record<string, any> {
  const lower = modelId.toLowerCase();
  if (lower.startsWith("qwen/")) {
    return { reasoning_effort: "none" };
  }
  if (lower.startsWith("openai/gpt-oss")) {
    return { reasoning_effort: "low" };
  }
  return {};
}

function parseResetDurationMs(resetHeader: string | null): number {
  if (!resetHeader) return 45_000;
  let totalMs = 0;
  const minMatch = resetHeader.match(/(\d+(?:\.\d+)?)m(?!s)/i);
  const secMatch = resetHeader.match(/(\d+(?:\.\d+)?)s/i);
  const msMatch = resetHeader.match(/(\d+(?:\.\d+)?)ms/i);
  if (minMatch) totalMs += parseFloat(minMatch[1]) * 60_000;
  if (secMatch) totalMs += parseFloat(secMatch[1]) * 1_000;
  if (msMatch) totalMs += parseFloat(msMatch[1]);
  return totalMs > 0 ? Math.min(Math.ceil(totalMs) + 500, 120_000) : 45_000;
}

function shortModelLabel(modelId: string): string {
  if (modelId.includes("qwen")) return "Qwen";
  if (modelId.includes("120b")) return "GPT-120B";
  if (modelId.includes("20b")) return "GPT-20B";
  return modelId.split("/").pop() || modelId;
}

export interface SmartGroqStreamResult {
  stream: AsyncIterable<string>;
  keyLabel: string;
  modelId: string;
  modelLabel: string;
}

/**
 * Distributes requests across all configured Groq keys (K1, K2, K3, ...) and
 * independent model TPM buckets using round-robin + header-based proactive cooldowns.
 */
export async function createSmartGroqStream(
  prompt: string,
  options: { maxTokens?: number; temperature?: number } = {}
): Promise<SmartGroqStreamResult> {
  const keys = getConfiguredGroqKeys();
  if (keys.length === 0) {
    throw new Error("No Groq API key configured (set groq_key_1..3 or GROQ_API_KEY).");
  }

  const maxTokens = options.maxTokens ?? 450;
  const temperature = options.temperature ?? 0.6;
  const startKeyOffset = keyRoundRobinCounter % keys.length;
  keyRoundRobinCounter = (keyRoundRobinCounter + 1) % 1_000_000;

  // Build slot schedule: rotate keys within each model tier so fastest primary model spreads across K1/K2/K3 first
  const allSlots: Array<{ keyIdx: number; label: string; apiKey: string; modelId: string; slotId: string }> = [];
  for (const modelId of GROQ_FALLBACK_MODELS) {
    for (let i = 0; i < keys.length; i++) {
      const idx = (startKeyOffset + i) % keys.length;
      const keyObj = keys[idx];
      allSlots.push({
        keyIdx: idx,
        label: keyObj.label,
        apiKey: keyObj.apiKey,
        modelId,
        slotId: `${keyObj.label}:${modelId}`,
      });
    }
  }

  const now = Date.now();
  const readySlots = allSlots.filter((s) => (slotCooldownUntil.get(s.slotId) || 0) <= now);
  const coolingSlots = allSlots
    .filter((s) => (slotCooldownUntil.get(s.slotId) || 0) > now)
    .sort((a, b) => (slotCooldownUntil.get(a.slotId) || 0) - (slotCooldownUntil.get(b.slotId) || 0));

  // Prefer non-cooling slots; only try the soonest-expiring cooling slot as last resort before Gemini
  const orderedSlots = readySlots.length > 0 ? readySlots : coolingSlots.slice(0, 1);
  let lastError: unknown = null;

  for (const slot of orderedSlots) {
    try {
      const client = getGroqClient(slot.apiKey);
      const requestPayload = {
        messages: [{ role: "user", content: prompt }],
        model: slot.modelId,
        temperature,
        max_tokens: maxTokens,
        stream: true,
        ...getGroqModelParams(slot.modelId),
      };

      const { data: groqStream, response } = await (
        client.chat.completions.create(requestPayload as any) as any
      ).withResponse();

      // Proactively check remaining TPM so next request skips nearly-full slots before hitting 429
      const remTokensRaw = response?.headers?.get?.("x-ratelimit-remaining-tokens");
      const resetRaw = response?.headers?.get?.("x-ratelimit-reset-tokens");
      const remTokens = remTokensRaw !== null && remTokensRaw !== undefined ? Number(remTokensRaw) : NaN;
      if (Number.isFinite(remTokens) && remTokens < 1600) {
        const cooldownMs = parseResetDurationMs(resetRaw);
        slotCooldownUntil.set(slot.slotId, Date.now() + cooldownMs);
      }

      const stream = (async function* () {
        for await (const chunk of groqStream) {
          const content = chunk.choices?.[0]?.delta?.content;
          if (content) yield content;
        }
      })();

      return {
        stream,
        keyLabel: slot.label,
        modelId: slot.modelId,
        modelLabel: `${shortModelLabel(slot.modelId)} (${slot.label})`,
      };
    } catch (err: any) {
      lastError = err;
      const msg = String(err?.message || "");
      const status = err?.status || err?.statusCode;

      if (status === 401 || msg.includes("401") || msg.includes("invalid_api_key")) {
        // Cool down all models for this invalid key for 10 minutes
        for (const m of GROQ_FALLBACK_MODELS) {
          slotCooldownUntil.set(`${slot.label}:${m}`, Date.now() + 600_000);
        }
      } else if (status === 429 || msg.includes("429") || msg.toLowerCase().includes("rate limit")) {
        slotCooldownUntil.set(slot.slotId, Date.now() + 60_000);
      } else {
        slotCooldownUntil.set(slot.slotId, Date.now() + 15_000);
      }

      console.warn(`⚠️ Groq slot ${slot.slotId} failed:`, msg);
    }
  }

  throw lastError instanceof Error ? lastError : new Error("All Groq keys/models exhausted or rate-limited");
}

// Backward-compatible default client & helpers
const defaultKeys = getConfiguredGroqKeys();
const groq = new Groq({
  apiKey: defaultKeys[0]?.apiKey || process.env.GROQ_API_KEY,
});

export default groq;

export async function streamGroq(prompt: string, model: string = GROQ_MODEL) {
  return groq.chat.completions.create({
    messages: [{ role: "user", content: prompt }],
    model,
    temperature: 0.6,
    max_tokens: 450,
    stream: true,
    ...getGroqModelParams(model),
  } as any);
}

export async function queryGroq(prompt: string, model: string = GROQ_MODEL) {
  return groq.chat.completions.create({
    messages: [{ role: "user", content: prompt }],
    model,
    temperature: 0.6,
    max_tokens: 450,
    ...getGroqModelParams(model),
  } as any);
}
