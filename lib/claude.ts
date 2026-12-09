import Anthropic from "@anthropic-ai/sdk";

// Default to Anthropic's lowest-latency model (Haiku 5.5) with Sonnet fallback
export const CLAUDE_MODEL = process.env.CLAUDE_MODEL || "claude-haiku-5-5";
export const CLAUDE_FALLBACK_MODELS = Array.from(
  new Set([CLAUDE_MODEL, "claude-sonnet-5-5"])
);

let cachedAnthropicKey: string | null = null;
let cachedAnthropicClient: Anthropic | null = null;

export function getAnthropicClient() {
  const apiKey = (process.env.ANTHROPIC_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("ANTHROPIC_API_KEY is not configured");
  }
  if (!cachedAnthropicClient || cachedAnthropicKey !== apiKey) {
    cachedAnthropicKey = apiKey;
    cachedAnthropicClient = new Anthropic({ apiKey });
  }
  return cachedAnthropicClient;
}

export async function streamClaude(
  prompt: string,
  model: string = CLAUDE_MODEL,
  maxTokens: number = 480
) {
  const client = getAnthropicClient();
  let lastErr: unknown = null;
  const modelsToTry = model === CLAUDE_MODEL ? CLAUDE_FALLBACK_MODELS : [model];

  for (const modelId of modelsToTry) {
    try {
      const stream = await client.messages.create({
        max_tokens: maxTokens,
        model: modelId,
        messages: [{ role: "user", content: prompt }],
        stream: true,
      });
      return stream;
    } catch (err: any) {
      lastErr = err;
      const msg = String(err?.message || "");
      // Auth failures shouldn't retry another Claude model and burn extra round-trip time
      if (err?.status === 401 || err?.status === 403 || msg.includes("401") || msg.includes("authentication_error")) {
        throw err;
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error("Claude streaming failed");
}
