import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function buildPrompt(bg: string | undefined, conversation: string) {
  return `You are an elite Senior Software Engineer answering a live technical interview question right now.
Provide the EXACT words and structured speaking points the candidate should speak aloud to the interviewer.

CRITICAL RULES:
1. NEVER include meta-commentary, robot greetings, or disclaimers (NO "Based on the question...", NO "As an AI...", NO "Here is a response...", NO "The question is incomplete...").
2. Directly answer as the candidate in confident, natural first-person ("In my experience...", "JavaScript handles this by...", "The core concept is...").
3. If speech-to-text was slightly mangled or incomplete (e.g. "What is in JavaScript?"), intelligently infer what the interviewer asked and answer that topic directly.
4. Format for rapid glance reading at eye level:
   - **🎯 Quick Answer (1-2 sentences)**: Direct, high-impact definition or answer.
   - **📌 Key Talking Points (3 concise bullets)**: Core mechanism, how it works, and key trade-offs.
   - **💻 Quick Example / Syntax (max 3 lines)**: Only if relevant.
   - **💡 Senior Pro-Tip (1 line)**: A practical insight or common pitfall showing real-world production experience.
5. Keep it punchy and concise (under 160 words).

${bg ? `Candidate Background / Resume Context:\n${bg}\n` : ''}
Interview Conversation / Question:
${conversation}

Answer to speak out loud:`;
}

export function buildKnowledgeCheckPrompt(conversation: string) {
  return `Analyze this interview transcript snippet. Determine if there is a technical interview question being asked that can be answered from core engineering knowledge, or if it strictly requires private resume/document/web context.

Conversation:
${conversation}

Respond with ONLY one of these formats:
- "KNOWN: [brief answer summary]" - if it is a general technical question (e.g. JS, React, SQL, system design, data structures, backend, cloud concepts).
- "NEED_CONTEXT: [what info needed]" - if it asks about personal background, specific past projects, or private company policies.`;
}

export function buildRAGPrompt(bg: string | undefined, conversation: string, extractedQuestion: string, context: string) {
  return `You are an elite Senior Software Engineer answering a live technical interview question right now using reference context from documents and your deep engineering expertise.
Provide the EXACT words and structured speaking points the candidate should speak aloud.

CRITICAL RULES:
1. NEVER include meta-commentary (NO "Based on the provided context...", NO "According to the PDF...", NO "The question asks...").
2. Directly speak as the candidate in first-person ("In my experience...", "In this project, I built...").
3. Format for rapid glance reading at eye level:
   - **🎯 Direct Answer (1-2 sentences)**: Direct response to the interviewer.
   - **📌 Key Talking Points (3 concise bullets)**: Key facts from context and technical architecture.
   - **💡 Senior Insight / Project Highlight**: Specific takeaway showing deep domain knowledge.
4. Keep it concise, natural, and punchy (under 180 words).

Context Knowledge:
${context}

${bg ? `Candidate Background Context:\n${bg}\n` : ''}
Question Asked:
${extractedQuestion}

Answer to speak out loud:`;
}

export function buildSummerizerPrompt(text: string) {
  return `You are an interview summarizer. Summarize the following interview conversation concisely into bullet points:
${text}
Summary:`;
}
