import Groq from 'groq-sdk';

// Initialize Groq client
const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

export default groq;

// Available Groq models - using currently supported models
export const GROQ_MODEL = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b'; // High-quality model for complex reasoning
export const GROQ_MODEL_FAST = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b'; // Ultra-fast for quick responses
export const GROQ_MODEL_BALANCED = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b'; // Balanced speed and quality

// Helper function for Groq streaming responses
export async function streamGroq(prompt: string, model: string = GROQ_MODEL) {
  const stream = await groq.chat.completions.create({
    messages: [
      {
        role: 'user',
        content: prompt
      }
    ],
    model: model,
    temperature: 0.7,
    max_tokens: 4000,
    stream: true,
  });

  return stream;
}

// Helper function for non-streaming responses
export async function queryGroq(prompt: string, model: string = GROQ_MODEL) {
  const response = await groq.chat.completions.create({
    messages: [
      {
        role: 'user',
        content: prompt
      }
    ],
    model: model,
    temperature: 0.7,
    max_tokens: 4000,
  });

  return response;
}
