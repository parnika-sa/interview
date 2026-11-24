"use client";
import ReactMarkdown from "react-markdown";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import RecorderTranscriber from "@/components/recorder";
import { useCallback, useEffect, useRef, useState } from "react";

import { FLAGS, HistoryData } from "@/lib/types";
import { Switch } from "@/components/ui/switch";
import { PDFManager } from "@/components/PDFManager";
import { PDFModal } from "@/components/PDFModal";
import { transcriptionManager, ChatMessage } from "@/lib/transcriptionManager";
import { ChatTranscription } from "@/components/ChatTranscription";
import { Sparkles, RefreshCw, EyeOff, Check, Copy, Bookmark, MessageSquare, Mic, FileText, ArrowRight } from "lucide-react";

interface CopilotProps {
  addInSavedData: (data: HistoryData) => void;
}

// Custom hook for completion streaming
function useGeminiCompletion(body: any) {
  const [completion, setCompletion] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<Error | null>(null);
  const [input, setInput] = useState<string>("");
  const [extractedQuestion, setExtractedQuestion] = useState<string>("");
  const [citations, setCitations] = useState<any[]>([]);

  const handleSubmit = useCallback(async (e?: React.FormEvent, customPrompt?: string) => {
    if (e) e.preventDefault();
    const promptToSubmit = (customPrompt !== undefined ? customPrompt : input).trim();
    if (!promptToSubmit) return;

    setIsLoading(true);
    setError(null);
    setCompletion("");
    setExtractedQuestion("");
    setCitations([]);

    try {
      const storedPin = typeof window !== 'undefined' ? localStorage.getItem("app_pin_auth") || "" : "";
      const response = await fetch("/api/completion", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-app-pin": storedPin,
        },
        body: JSON.stringify({
          ...body,
          prompt: promptToSubmit,
        }),
      });

      if (!response.ok) {
        if (response.status === 503) {
          const errorData = await response.json();
          setCompletion("⚠️ AI service is busy. Retrying in a moment...");
          if (errorData.extractedQuestion) setExtractedQuestion(errorData.extractedQuestion);
          if (errorData.citations) setCitations(errorData.citations);
          return;
        }
        throw new Error(`HTTP error ${response.status}`);
      }

      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      if (!reader) throw new Error("No response stream");

      let result = "";
      let buffer = "";
      let isInSources = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value, { stream: true });
        buffer += chunk;

        if (buffer.includes('---SOURCES---')) {
          const parts = buffer.split('---SOURCES---');
          const beforeSources = parts[0];
          const afterSources = parts[1] || '';

          if (beforeSources && !isInSources) {
            result += beforeSources;
            setCompletion(result);
          }

          isInSources = true;
          if (afterSources.trim()) {
            try {
              const parsed = JSON.parse(afterSources.trim());
              if (parsed.type === 'citations') {
                setCitations(parsed.citations);
                if (parsed.extractedQuestion) {
                  setExtractedQuestion(parsed.extractedQuestion);
                }
              }
            } catch (e) {}
          }
          buffer = '';
          continue;
        }

        if (!isInSources) {
          result += chunk;
          setCompletion(result);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err : new Error("Unknown error"));
    } finally {
      setIsLoading(false);
    }
  }, [input, body]);

  const stop = useCallback(() => {
    setIsLoading(false);
  }, []);

  return {
    completion,
    isLoading,
    error,
    input,
    setInput,
    handleSubmit,
    stop,
    extractedQuestion,
    citations,
  };
}

export function Copilot({ addInSavedData }: CopilotProps) {
  const [transcribedText, setTranscribedText] = useState<string>("");
  const [flag, setFlag] = useState<FLAGS>(FLAGS.COPILOT);
  const [bg, setBg] = useState<string>("");
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [stealthMode, setStealthMode] = useState<boolean>(false);
  const [autoProcess, setAutoProcess] = useState<boolean>(true);
  const [modelProvider, setModelProvider] = useState<'groq' | 'claude'>('claude');
  const [leftTab, setLeftTab] = useState<'captions' | 'setup' | 'resume'>('captions');
  const [isCopied, setIsCopied] = useState(false);
  const [manualQuestion, setManualQuestion] = useState<string>("");

  const [pdfModal, setPdfModal] = useState<{
    isOpen: boolean;
    filename: string;
    page?: number;
    citation?: any;
  }>({
    isOpen: false,
    filename: '',
    page: undefined,
    citation: undefined,
  });

  const inputRef = useRef(transcribedText);
  inputRef.current = transcribedText;

  const autoProcessTimerRef = useRef<NodeJS.Timeout | null>(null);
  const lastProcessedTextRef = useRef<string>("");

  const { completion, stop, isLoading, error, setInput, handleSubmit, extractedQuestion, citations } =
    useGeminiCompletion({
      bg,
      flag,
      modelProvider,
    });

  // Sync transcription messages
  useEffect(() => {
    const interval = setInterval(() => {
      setChatMessages(transcriptionManager.getMessages());
    }, 500);
    return () => clearInterval(interval);
  }, []);

  // Handle incoming transcription + AUTO PROCESS
  const addTextinTranscription = useCallback((text: string, speaker: 'user' | 'system' | 'external' = 'external') => {
    const formattedText = transcriptionManager.formatWithTimestamp(text);
    const updatedFullText = (inputRef.current + " " + text).trim();

    setInput((prev) => (prev ? prev + "\n" + formattedText : formattedText));
    setTranscribedText(updatedFullText);
    setChatMessages(transcriptionManager.getMessages());

    // Auto-Process Debounce (1.5 seconds silence after speech)
    if (autoProcess) {
      if (autoProcessTimerRef.current) {
        clearTimeout(autoProcessTimerRef.current);
      }

      autoProcessTimerRef.current = setTimeout(() => {
        const textToProcess = inputRef.current.trim();
        if (textToProcess.split(' ').length >= 3 && textToProcess !== lastProcessedTextRef.current) {
          lastProcessedTextRef.current = textToProcess;
          console.log('⚡ Auto-triggering AI answer for:', textToProcess);
          handleSubmit(undefined, textToProcess);
        }
      }, 1500);
    }
  }, [autoProcess, handleSubmit, setInput]);

  // Keyboard shortcut: Ctrl+Shift+C
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.code === 'KeyC') {
        setStealthMode((prev) => !prev);
      }
      if (e.ctrlKey && e.key === 'Enter') {
        e.preventDefault();
        handleSubmit(undefined, transcribedText);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleSubmit, transcribedText]);

  const clearTranscriptionChange = () => {
    setInput("");
    setTranscribedText("");
    lastProcessedTextRef.current = "";
    transcriptionManager.reset();
    setChatMessages([]);
  };

  const handleCopy = () => {
    if (!completion) return;
    navigator.clipboard.writeText(completion);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
  };

  const handleSave = () => {
    if (!completion) return;
    addInSavedData({
      createdAt: new Date().toISOString(),
      data: completion,
      tag: modelProvider === 'claude' ? "Claude 3.5" : "Groq Fast",
    });
  };

  // Stealth mode overlay button
  if (stealthMode) {
    return (
      <button
        style={{
          position: 'fixed',
          top: 12,
          right: 12,
          zIndex: 9999,
          background: '#ffffff',
          color: '#0f172a',
          borderRadius: '9999px',
          padding: '6px 14px',
          border: '1px solid #e2e8f0',
          cursor: 'pointer',
          boxShadow: '0 4px 14px rgba(0,0,0,0.08)',
          fontSize: '12px',
          fontWeight: 600,
        }}
        title="Restore (Ctrl+Shift+C)"
        onClick={() => setStealthMode(false)}
      >
        👁️ Show Copilot
      </button>
    );
  }

  // Active question title
  const displayQuestion = extractedQuestion || (chatMessages.length > 0 ? chatMessages[chatMessages.length - 1].text : "");

  return (
    <div className="w-full max-w-[1600px] mx-auto p-2 pt-1 min-h-[96vh] flex flex-col gap-2 bg-[#f8fafc]">
      {/* 2-SECTION SPLIT: LEFT (INPUTS & QUESTION) vs RIGHT (ANSWER AT EYE LEVEL) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 flex-1 items-start">
        
        {/* ================= LEFT SECTION (5 Cols): Controls, Inputs & Interviewer Question ================= */}
        <div className="lg:col-span-5 flex flex-col gap-2.5">
          
          {/* Top Unified Controls Bar (Clean Light Theme) */}
          <div className="bg-white border border-slate-200/90 rounded-xl p-2.5 shadow-sm flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse"></span>
              <span className="text-xs font-semibold text-slate-800 tracking-tight">Interview Copilot</span>
            </div>

            {/* Model & Auto-Answer Toggles */}
            <div className="flex items-center gap-2">
              {/* Model Selector */}
              <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-[11px]">
                <button
                  type="button"
                  onClick={() => setModelProvider('claude')}
                  className={`px-2 py-1 rounded-md font-medium transition-all ${
                    modelProvider === 'claude'
                      ? 'bg-white text-purple-700 shadow-sm font-semibold'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  🧠 Claude
                </button>
                <button
                  type="button"
                  onClick={() => setModelProvider('groq')}
                  className={`px-2 py-1 rounded-md font-medium transition-all ${
                    modelProvider === 'groq'
                      ? 'bg-white text-blue-700 shadow-sm font-semibold'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  ⚡ Groq
                </button>
              </div>

              {/* Auto Answer Toggle */}
              <div className="flex items-center gap-1.5 bg-slate-100 px-2 py-1 rounded-lg border border-slate-200">
                <span className="text-[11px] font-medium text-slate-600">Auto</span>
                <Switch
                  checked={autoProcess}
                  onCheckedChange={setAutoProcess}
                  className="scale-75 data-[state=checked]:bg-emerald-600"
                />
              </div>

              {/* Stealth Button */}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setStealthMode(true)}
                className="h-7 px-2 text-[11px] text-slate-500 hover:text-slate-900 hover:bg-slate-100 border border-transparent hover:border-slate-200"
                title="Hide window (Ctrl+Shift+C)"
              >
                <EyeOff className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>

          {/* Interviewer Question Card */}
          <div className="bg-white border-2 border-blue-500/30 rounded-xl p-3.5 shadow-sm">
            <div className="flex items-center justify-between mb-1.5">
              <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-blue-600">
                <span className="w-2 h-2 rounded-full bg-blue-600"></span>
                Interviewer Question
              </div>
              {isLoading && (
                <span className="flex items-center gap-1 text-[11px] text-amber-600 font-medium">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  Generating...
                </span>
              )}
            </div>
            <p className="text-sm font-semibold text-slate-900 leading-snug">
              {displayQuestion ? `"${displayQuestion}"` : "Listening... Speak in Google Meet or type below."}
            </p>
          </div>

          {/* Quick Offline Question Input Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-1.5 shadow-sm flex items-center gap-1.5">
            <input
              type="text"
              placeholder="Type question offline (e.g. What is closure?)..."
              value={manualQuestion}
              onChange={(e) => setManualQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && manualQuestion.trim()) {
                  handleSubmit(undefined, manualQuestion);
                  setManualQuestion("");
                }
              }}
              className="flex-1 bg-transparent px-2.5 py-1 text-xs text-slate-800 placeholder-slate-400 focus:outline-none"
            />
            <Button
              size="sm"
              onClick={() => {
                if (manualQuestion.trim()) {
                  handleSubmit(undefined, manualQuestion);
                  setManualQuestion("");
                }
              }}
              disabled={isLoading || !manualQuestion.trim()}
              className="bg-blue-600 hover:bg-blue-700 text-white text-xs h-7 px-3 rounded-lg font-medium shadow-none shrink-0"
            >
              {isLoading ? "..." : "Ask ↵"}
            </Button>
          </div>

          {/* Left Tabs (Live Captions, Audio Setup, Resume) */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-2.5 flex-1 flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2 mb-2">
              <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => setLeftTab('captions')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all ${
                    leftTab === 'captions'
                      ? 'bg-white text-slate-900 shadow-sm font-semibold'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  💬 Captions ({chatMessages.length})
                </button>
                <button
                  type="button"
                  onClick={() => setLeftTab('setup')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all ${
                    leftTab === 'setup'
                      ? 'bg-white text-slate-900 shadow-sm font-semibold'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  🎙️ Audio Setup
                </button>
                <button
                  type="button"
                  onClick={() => setLeftTab('resume')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all ${
                    leftTab === 'resume'
                      ? 'bg-white text-slate-900 shadow-sm font-semibold'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  📄 Resume / PDF
                </button>
              </div>

              {leftTab === 'captions' && (
                <button
                  type="button"
                  onClick={clearTranscriptionChange}
                  className="text-[11px] text-slate-400 hover:text-red-600 transition-colors"
                >
                  Clear
                </button>
              )}
            </div>

            {/* TAB CONTENTS */}
            <div className="flex-1 min-h-[220px]">
              {leftTab === 'captions' && (
                <ChatTranscription
                  messages={chatMessages}
                  onClear={clearTranscriptionChange}
                  className="h-[220px] rounded-lg border border-slate-100 bg-slate-50/50"
                />
              )}

              {leftTab === 'setup' && (
                <div className="p-2 bg-slate-50 rounded-lg border border-slate-100">
                  <RecorderTranscriber addTextinTranscription={addTextinTranscription} />
                </div>
              )}

              {leftTab === 'resume' && (
                <div className="p-2 bg-slate-50 rounded-lg border border-slate-100">
                  <p className="text-[11px] text-slate-500 mb-2">
                    Upload your resume to answer project and experience questions automatically.
                  </p>
                  <PDFManager />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ================= RIGHT SECTION (7 Cols): Eye-Level Spoken Answer ================= */}
        <div className="lg:col-span-7 flex flex-col">
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 min-h-[580px] flex flex-col">
            {/* Header: Zero Vertical Waste */}
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5 mb-3">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-md bg-emerald-50 text-emerald-600 flex items-center justify-center text-xs font-bold border border-emerald-200">
                  ⚡
                </span>
                <div>
                  <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    Spoken Answer (Say This Out Loud)
                  </h2>
                  <span className="text-[10px] text-slate-400">Eye-Level Teleprompter</span>
                </div>
              </div>

              {/* Actions */}
              <div className="flex items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleCopy}
                  disabled={!completion}
                  className="h-7 px-2.5 text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
                >
                  {isCopied ? "✓ Copied" : <><Copy className="w-3.5 h-3.5 mr-1" /> Copy</>}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleSave}
                  disabled={!completion}
                  className="h-7 px-2.5 text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
                >
                  <Bookmark className="w-3.5 h-3.5 mr-1" /> Save
                </Button>
              </div>
            </div>

            {/* Answer Body (Clean Light Markdown, Highly Legible) */}
            <div className="flex-1 overflow-y-auto pr-1">
              {completion ? (
                <div className="prose prose-slate max-w-none text-[15px] leading-relaxed text-slate-800 space-y-2">
                  <ReactMarkdown>{completion}</ReactMarkdown>
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-slate-400 py-20 text-center space-y-2">
                  <div className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 text-lg">
                    💬
                  </div>
                  <p className="text-sm font-medium text-slate-600">Answers will appear here right at eye level.</p>
                  <p className="text-xs text-slate-400 max-w-sm">
                    Connect Google Meet or type a question on the left. The answer is positioned at the top of your screen so you look straight into the camera.
                  </p>
                </div>
              )}
            </div>

            {/* Sources / Citations footer if present */}
            {citations && citations.length > 0 && (
              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center gap-2 flex-wrap text-xs text-slate-500">
                <span className="font-semibold text-slate-700">📚 Sources:</span>
                {citations.map((c, i) => (
                  <span key={i} className="bg-slate-100 text-slate-700 px-2 py-0.5 rounded text-[11px] border border-slate-200">
                    {c.filename || c.source} {c.page ? `(p.${c.page})` : ''}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

      </div>

      {/* PDF Modal */}
      <PDFModal
        isOpen={pdfModal.isOpen}
        onClose={() => setPdfModal({ isOpen: false, filename: '' })}
        filename={pdfModal.filename}
        page={pdfModal.page}
        citation={pdfModal.citation}
      />
    </div>
  );
}
