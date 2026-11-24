import groq, { GROQ_MODEL } from "@/lib/groq";
import { streamClaude } from "@/lib/claude";
import { FLAGS } from "@/lib/types";
import { buildPrompt, buildSummerizerPrompt, buildRAGPrompt, buildKnowledgeCheckPrompt } from "@/lib/utils";

export const runtime = "nodejs";

async function getLLMStream(prompt: string, provider: string = 'groq') {
  if (provider === 'claude' && process.env.ANTHROPIC_API_KEY) {
    try {
      console.log('🤖 Streaming using Anthropic Claude...');
      const claudeStream = await streamClaude(prompt);
      return (async function* () {
        for await (const chunk of claudeStream) {
          if (chunk.type === 'content_block_delta' && (chunk.delta as any)?.text) {
            yield (chunk.delta as any).text;
          }
        }
      })();
    } catch (claudeErr) {
      console.warn('⚠️ Claude stream failed, falling back to Groq:', claudeErr);
    }
  }

  // Fast Groq Stream
  console.log('⚡ Streaming using Groq:', GROQ_MODEL);
  const groqStream = await groq.chat.completions.create({
    messages: [
      {
        role: 'user',
        content: prompt,
      },
    ],
    model: GROQ_MODEL,
    temperature: 0.6,
    max_tokens: 1500,
    stream: true,
  });

  return (async function* () {
    for await (const chunk of groqStream) {
      const content = chunk.choices[0]?.delta?.content;
      if (content) yield content;
    }
  })();
}

export async function POST(req: Request) {
  const clientPin = req.headers.get('x-app-pin');
  const requiredPin = process.env.APP_PIN || '1234';
  if (requiredPin && clientPin !== requiredPin) {
    return new Response(JSON.stringify({ error: 'Unauthorized: Invalid PIN' }), { status: 401 });
  }

  const { bg, flag, prompt: transcribe, modelProvider = 'groq' } = await req.json();

  if (flag === FLAGS.COPILOT) {
    // Step 1: Quick Knowledge Check
    console.log('🤔 Checking AI knowledge...');
    let hasKnowledge = true;

    try {
      const knowledgeCheck = await groq.chat.completions.create({
        messages: [
          {
            role: 'user',
            content: buildKnowledgeCheckPrompt(transcribe),
          },
        ],
        model: GROQ_MODEL,
        temperature: 0.2,
        max_tokens: 150,
        stream: false,
      });
      const content = knowledgeCheck.choices[0]?.message?.content || '';
      hasKnowledge = content.startsWith('KNOWN:') || !content.startsWith('NEED_CONTEXT:');
    } catch (error) {
      console.warn('Knowledge check skipped, defaulting to direct AI knowledge:', error);
      hasKnowledge = true;
    }

    console.log('🧠 Decision:', hasKnowledge ? 'DIRECT_AI_KNOWLEDGE' : 'TRIGGER_RAG');

    let promptToSend = '';
    let ragCitations: any[] = [];
    let detectedQuestionTitle = '';

    if (hasKnowledge) {
      promptToSend = buildPrompt(bg, transcribe);
    } else {
      try {
        const { ragOrchestrator } = await import('@/lib/agents/ragOrchestrator');
        const ragData = await ragOrchestrator.processTranscript(transcribe, bg);

        if (ragData.searchPerformed && ragData.extractedQuestion) {
          detectedQuestionTitle = ragData.extractedQuestion.question;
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
        console.error('RAG processing failed, falling back to AI knowledge:', ragError);
        promptToSend = buildPrompt(bg, transcribe);
      }
    }

    try {
      const streamGenerator = await getLLMStream(promptToSend, modelProvider);
      const encoder = new TextEncoder();

      const responseStream = new ReadableStream({
        async start(controller) {
          try {
            let hasContent = false;
            for await (const chunk of streamGenerator) {
              hasContent = true;
              controller.enqueue(encoder.encode(chunk));
            }

            if (!hasContent) {
              controller.enqueue(encoder.encode('Could not generate response. Please repeat the question.'));
            }

            // Append sources separator if citations exist
            if (ragCitations && ragCitations.length > 0) {
              const citationsPayload = `\n\n---SOURCES---\n` + JSON.stringify({
                type: 'citations',
                citations: ragCitations,
                extractedQuestion: detectedQuestionTitle,
              });
              controller.enqueue(encoder.encode(citationsPayload));
            }

            controller.close();
          } catch (streamErr) {
            console.error('Streaming response error:', streamErr);
            controller.enqueue(encoder.encode(`\n\n[Error generating response: ${streamErr instanceof Error ? streamErr.message : 'Unknown'}]`));
            controller.close();
          }
        },
      });

      return new Response(responseStream, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Transfer-Encoding': 'chunked',
        },
      });
    } catch (llmErr) {
      console.error('LLM API error:', llmErr);
      return new Response(
        JSON.stringify({
          error: llmErr instanceof Error ? llmErr.message : 'AI service unavailable',
        }),
        {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }
  } else if (flag === FLAGS.SUMMERIZER) {
    const prompt = buildSummerizerPrompt(transcribe);
    try {
      const streamGenerator = await getLLMStream(prompt, modelProvider);
      const encoder = new TextEncoder();

      const responseStream = new ReadableStream({
        async start(controller) {
          try {
            for await (const chunk of streamGenerator) {
              controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
          } catch (err) {
            controller.close();
          }
        },
      });

      return new Response(responseStream, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Transfer-Encoding': 'chunked',
        },
      });
    } catch (err) {
      return new Response(JSON.stringify({ error: 'Summarizer error' }), { status: 500 });
    }
  }

  return new Response(JSON.stringify({ error: 'Invalid request' }), { status: 400 });
}
