import groq, { GROQ_MODEL } from "@/lib/groq";
import { streamClaude } from "@/lib/claude";
import genAI from "@/lib/gemini";
import { FLAGS } from "@/lib/types";
import { buildPrompt, buildSummerizerPrompt, buildRAGPrompt, buildKnowledgeCheckPrompt } from "@/lib/utils";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

// Lightweight warmup handler to prevent Vercel serverless cold starts
export async function GET() {
  return new Response(JSON.stringify({ ok: true, ts: Date.now() }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function stripThinkingTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

/**
 * Wraps an async string generator to cleanly strip `<think>...</think>` reasoning blocks
 * that some reasoning models (like Qwen3) emit at the start of a stream.
 */
async function* filterThinkStream(source: AsyncIterable<string>): AsyncGenerator<string> {
  let buffer = "";
  let inThink = false;
  let checkedStart = false;

  for await (const chunk of source) {
    buffer += chunk;

    if (!checkedStart) {
      const trimmed = buffer.trimStart();
      if (trimmed.length < 7 && "<think>".startsWith(trimmed)) {
        continue;
      }
      checkedStart = true;
      if (trimmed.startsWith("<think>")) {
        inThink = true;
        buffer = trimmed.slice(7);
      }
    }

    if (inThink) {
      const closeIdx = buffer.indexOf("</think>");
      if (closeIdx !== -1) {
        inThink = false;
        const remainder = buffer.slice(closeIdx + 8).replace(/^\s+/, "");
        buffer = "";
        if (remainder) yield remainder;
      }
      continue;
    }

    if (buffer) {
      yield buffer;
      buffer = "";
    }
  }

  if (!inThink && buffer) {
    yield buffer;
  }
}

let claudeAuthFailed = false;

async function getLLMStream(
  prompt: string,
  provider: string = "groq"
): Promise<{ stream: AsyncIterable<string>; modelUsed: string }> {
  // Tier 1: Try Anthropic Claude if requested, configured, and not known-invalid auth
  if (provider === "claude" && process.env.ANTHROPIC_API_KEY && !claudeAuthFailed) {
    try {
      console.log("🤖 Streaming using Anthropic Claude...");
      const claudeStream = await streamClaude(prompt);
      const stream = (async function* () {
        for await (const chunk of claudeStream) {
          if (chunk.type === "content_block_delta" && (chunk.delta as any)?.text) {
            yield (chunk.delta as any).text;
          }
        }
      })();
      return { stream, modelUsed: "Claude" };
    } catch (claudeErr) {
      const msg = (claudeErr as Error)?.message || "";
      if (msg.includes("401") || msg.includes("authentication_error")) {
        claudeAuthFailed = true;
      }
      console.warn("⚠️ Claude failed, falling back to Groq:", msg);
    }
  }

  // Tier 2: Try Groq (Primary fast model, then backup Groq model)
  const groqModels = Array.from(new Set([GROQ_MODEL, "openai/gpt-oss-120b", "openai/gpt-oss-20b"]));
  if (process.env.GROQ_API_KEY) {
    for (const modelId of groqModels) {
      try {
        console.log("⚡ Streaming using Groq:", modelId);
        const groqStream = await groq.chat.completions.create({
          messages: [{ role: "user", content: prompt }],
          model: modelId,
          temperature: 0.6,
          max_tokens: 750,
          stream: true,
        });

        const stream = (async function* () {
          for await (const chunk of groqStream) {
            const content = chunk.choices[0]?.delta?.content;
            if (content) yield content;
          }
        })();
        return {
          stream: filterThinkStream(stream),
          modelUsed: provider === "claude" ? "Groq (Fallback)" : "Groq",
        };
      } catch (groqErr) {
        console.warn(`⚠️ Groq model ${modelId} failed:`, (groqErr as Error)?.message);
      }
    }
  }

  // Tier 3: Emergency Gemini Fallback
  if (process.env.GEMINI_API_KEY) {
    const geminiModels = Array.from(
      new Set([process.env.MODEL || "gemini-3.5-flash-lite", "gemini-2.5-flash"])
    );
    for (const gemModel of geminiModels) {
      try {
        console.log("🌟 Fallback streaming using Gemini:", gemModel);
        const model = genAI.getGenerativeModel({ model: gemModel });
        const result = await model.generateContentStream(prompt);
        const stream = (async function* () {
          for await (const chunk of result.stream) {
            const text = chunk.text();
            if (text) yield text;
          }
        })();
        return { stream, modelUsed: "Gemini (Fallback)" };
      } catch (gemErr) {
        console.warn(`⚠️ Gemini fallback ${gemModel} failed:`, (gemErr as Error)?.message);
      }
    }
  }

  throw new Error("All AI providers (Claude, Groq, Gemini) are currently unavailable. Check API keys/quotas.");
}

export async function POST(req: Request) {
  const clientPin = req.headers.get("x-app-pin");
  const requiredPin = process.env.APP_PIN || "1234";
  if (requiredPin && clientPin !== requiredPin) {
    return new Response(JSON.stringify({ error: "Unauthorized: Invalid PIN" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const {
    bg,
    flag,
    prompt: transcribe,
    modelProvider = "groq",
    usePdfKnowledge = true,
  } = body;

  if (!transcribe || typeof transcribe !== "string" || !transcribe.trim()) {
    return new Response(JSON.stringify({ error: "Empty question or transcript" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (flag === FLAGS.COPILOT) {
    // Step 1: Zero-latency routing when PDFs are disabled; fast check only when PDFs are active
    let hasKnowledge = true;
    const needsLiveWebSearch = /\b(2025|2026|latest release|current price|today'?s|breaking news)\b/i.test(transcribe);

    if (!usePdfKnowledge && !needsLiveWebSearch) {
      // Skip extra LLM round-trip completely (~500ms saved!)
      hasKnowledge = true;
    } else if (needsLiveWebSearch) {
      hasKnowledge = false;
    } else {
      try {
        if (process.env.GROQ_API_KEY) {
          const knowledgeCheck = await groq.chat.completions.create({
            messages: [
              {
                role: "user",
                content: buildKnowledgeCheckPrompt(transcribe, Boolean(usePdfKnowledge)),
              },
            ],
            model: GROQ_MODEL,
            temperature: 0.1,
            max_tokens: 40,
            stream: false,
          });
          const rawDecision = knowledgeCheck.choices[0]?.message?.content || "";
          const cleanedDecision = stripThinkingTags(rawDecision);
          hasKnowledge = !cleanedDecision.toUpperCase().startsWith("NEED_CONTEXT:");
        }
      } catch (error) {
        console.warn("Knowledge check skipped, defaulting to direct AI knowledge:", error);
        hasKnowledge = true;
      }
    }

    console.log("🧠 Routing Decision:", hasKnowledge ? "DIRECT_AI" : "RAG", "| PDF Enabled:", usePdfKnowledge);

    let promptToSend = "";
    let ragCitations: any[] = [];
    let detectedQuestionTitle = "";

    if (hasKnowledge) {
      promptToSend = buildPrompt(bg, transcribe);
    } else {
      try {
        const { ragOrchestrator } = await import("@/lib/agents/ragOrchestrator");
        const ragData = await ragOrchestrator.processTranscript(transcribe, bg, {
          searchPdf: Boolean(usePdfKnowledge),
          searchWeb: true,
        });

        const hasContext = ragData.searchPerformed && ragData.context.combinedContext.trim().length > 0;
        if (hasContext) {
          detectedQuestionTitle = ragData.extractedQuestion?.question || transcribe.trim();
          ragCitations = ragData.context.citations || [];
          promptToSend = buildRAGPrompt(
            bg,
            transcribe,
            detectedQuestionTitle,
            ragData.context.combinedContext
          );
        } else {
          promptToSend = buildPrompt(bg, transcribe);
        }
      } catch (ragError) {
        console.error("RAG processing failed, falling back to direct AI:", ragError);
        promptToSend = buildPrompt(bg, transcribe);
      }
    }

    try {
      const { stream: streamGenerator, modelUsed } = await getLLMStream(promptToSend, modelProvider);
      const encoder = new TextEncoder();

      const responseStream = new ReadableStream({
        async start(controller) {
          try {
            let hasContent = false;
            for await (const chunk of streamGenerator) {
              if (chunk) {
                hasContent = true;
                controller.enqueue(encoder.encode(chunk));
              }
            }

            if (!hasContent) {
              controller.enqueue(encoder.encode("Could not generate response. Please try again."));
            }

            if (ragCitations && ragCitations.length > 0) {
              const citationsPayload =
                `\n\n---SOURCES---\n` +
                JSON.stringify({
                  type: "citations",
                  citations: ragCitations,
                  extractedQuestion: detectedQuestionTitle,
                });
              controller.enqueue(encoder.encode(citationsPayload));
            }

            controller.close();
          } catch (streamErr) {
            console.error("Streaming response error:", streamErr);
            controller.enqueue(
              encoder.encode(
                `\n\n⚠️ Stream interrupted: ${streamErr instanceof Error ? streamErr.message : "Unknown error"}`
              )
            );
            controller.close();
          }
        },
      });

      return new Response(responseStream, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Transfer-Encoding": "chunked",
          "X-Model-Used": modelUsed,
        },
      });
    } catch (llmErr) {
      console.error("LLM API error:", llmErr);
      return new Response(
        JSON.stringify({
          error: llmErr instanceof Error ? llmErr.message : "AI service unavailable",
        }),
        {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
  } else if (flag === FLAGS.SUMMERIZER) {
    const prompt = buildSummerizerPrompt(transcribe);
    try {
      const { stream: streamGenerator, modelUsed } = await getLLMStream(prompt, modelProvider);
      const encoder = new TextEncoder();

      const responseStream = new ReadableStream({
        async start(controller) {
          try {
            for await (const chunk of streamGenerator) {
              controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
          } catch {
            controller.close();
          }
        },
      });

      return new Response(responseStream, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Transfer-Encoding": "chunked",
          "X-Model-Used": modelUsed,
        },
      });
    } catch (err) {
      return new Response(
        JSON.stringify({ error: err instanceof Error ? err.message : "Summarizer error" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }
  }

  return new Response(JSON.stringify({ error: "Invalid request flag" }), {
    status: 400,
    headers: { "Content-Type": "application/json" },
  });
}
