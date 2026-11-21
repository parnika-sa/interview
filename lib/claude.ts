import Anthropic from '@anthropic-ai/sdk';

export const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-3-5-sonnet-20241022';

export function getAnthropicClient() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error('ANTHROPIC_API_KEY is not configured in .env.local');
  }
  return new Anthropic({ apiKey });
}

export async function streamClaude(prompt: string, model: string = CLAUDE_MODEL) {
  const client = getAnthropicClient();
  const stream = await client.messages.create({
    max_tokens: 2000,
    model: model,
    messages: [
      {
        role: 'user',
        content: prompt
      }
    ],
    stream: true,
  });

  return stream;
}
