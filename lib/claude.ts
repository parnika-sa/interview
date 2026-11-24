import Anthropic from '@anthropic-ai/sdk';

// Upgraded to Claude Sonnet 5.5 as recommended by Anthropic
export const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';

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
    max_tokens: 1500,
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
