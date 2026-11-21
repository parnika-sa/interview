"use client";
import ReactMarkdown from "react-markdown";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import RecorderTranscriber from "@/components/recorder";
import { useCallback, useEffect, useRef, useState } from "react";

import { FLAGS, HistoryData } from "@/lib/types";
import { Switch } from "@/components/ui/switch";
import { PDFManager } from "@/components/PDFManager";
import { PDFModal } from "@/components/PDFModal";
import { transcriptionManager, ChatMessage } from "@/lib/transcriptionManager";
import { ChatTranscription } from "@/components/ChatTranscription";
import { Sparkles, Zap, Shield, FileText, RefreshCw, Eye, EyeOff, Bot } from "lucide-react";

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
      const response = await fetch("/api/completion", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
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
  const [showChatView, setShowChatView] = useState<boolean>(true);
  const [stealthMode, setStealthMode] = useState<boolean>(false);
  const [autoProcess, setAutoProcess] = useState<boolean>(true);
  const [modelProvider, setModelProvider] = useState<'groq' | 'claude'>('groq');
  const [activeTab, setActiveTab] = useState<string>("transcription");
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

  // Keep chat messages synced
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
        // Only trigger if text has at least 3 words and changed from last run
        if (textToProcess.split(' ').length >= 3 && textToProcess !== lastProcessedTextRef.current) {
          lastProcessedTextRef.current = textToProcess;
          console.log('⚡ Auto-triggering AI answer for:', textToProcess);
          handleSubmit(undefined, textToProcess);
        }
      }, 1500);
    }
  }, [autoProcess, handleSubmit, setInput]);

  // Keyboard shortcut: Ctrl+Shift+C to toggle stealth mode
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
          top: 16,
          right: 16,
          zIndex: 9999,
          background: '#0f172a',
          color: '#38bdf8',
          borderRadius: '9999px',
          padding: '8px 16px',
          border: '1px solid #334155',
          cursor: 'pointer',
          boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
        }}
        title="Restore Copilot (Ctrl+Shift+C)"
        onClick={() => setStealthMode(false)}
      >
        🕵️ Stealth Mode Active
      </button>
    );
  }

  // Derive active question to display
  const displayQuestion = extractedQuestion || (chatMessages.length > 0 ? chatMessages[chatMessages.length - 1].text : "");

  return (
    <div className="max-w-6xl mx-auto space-y-4">
      {/* TOP HUD / CONTROL BAR */}
      <header className="bg-slate-900 text-white rounded-xl p-3 px-4 shadow-md border border-slate-800 flex flex-wrap items-center justify-between gap-3">
        {/* Brand & Status */}
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center font-bold text-white shadow-sm">
            AI
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-semibold text-slate-100">Live Interview Teleprompter</h1>
              <span className="flex items-center gap-1 text-[11px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded-full font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                Meet Audio
              </span>
            </div>
            <p className="text-[11px] text-slate-400">Eye-level HUD for real-time interview answers</p>
          </div>
        </div>

        {/* Quick Toggles */}
        <div className="flex items-center gap-3 flex-wrap">
          {/* Model Switcher */}
          <div className="flex items-center bg-slate-800 rounded-lg p-1 border border-slate-700 text-xs">
            <button
              type="button"
              onClick={() => setModelProvider('groq')}
              className={`px-2.5 py-1 rounded-md font-medium transition-all ${
                modelProvider === 'groq'
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              ⚡ Groq (Fast)
            </button>
            <button
              type="button"
              onClick={() => setModelProvider('claude')}
              className={`px-2.5 py-1 rounded-md font-medium transition-all ${
                modelProvider === 'claude'
                  ? 'bg-purple-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              🧠 Claude 3.5
            </button>
          </div>

          {/* Auto Process Toggle */}
          <div className="flex items-center gap-2 bg-slate-800 px-3 py-1.5 rounded-lg border border-slate-700">
            <span className="text-xs font-medium text-slate-300">Auto Answer</span>
            <Switch
              checked={autoProcess}
              onCheckedChange={setAutoProcess}
              className="data-[state=checked]:bg-emerald-600 scale-90"
            />
          </div>

          {/* Action buttons */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setStealthMode(true)}
            className="text-xs h-8 bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 hover:text-white"
            title="Hide window (Ctrl+Shift+C)"
          >
            <EyeOff className="w-3.5 h-3.5 mr-1" />
            Stealth
          </Button>
        </div>
      </header>

      {/* EYE-LEVEL HERO SECTION: QUESTION & INSTANT SPEAKING POINTS */}
      <section className="bg-slate-950 border border-slate-800 rounded-2xl p-5 shadow-2xl space-y-4">
        {/* Active Question Bar */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5 flex items-start gap-3">
          <div className="mt-0.5 w-6 h-6 rounded-md bg-blue-500/20 text-blue-400 flex items-center justify-center font-bold text-xs flex-shrink-0">
            Q
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-blue-400">
                Latest Interviewer Question
              </span>
              {isLoading && (
                <span className="flex items-center gap-1.5 text-xs text-amber-400 font-medium">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  Generating Answer...
                </span>
              )}
            </div>
            <p className="text-base text-slate-100 font-medium leading-snug">
              {displayQuestion ? `"${displayQuestion}"` : "Waiting for interviewer to ask a question..."}
            </p>
          </div>
        </div>

        {/* Quick Offline / Manual Question Input */}
        <div className="flex items-center gap-2">
          <input
            type="text"
            placeholder="Type a question to test offline (e.g. What is closure in JavaScript?)..."
            value={manualQuestion}
            onChange={(e) => setManualQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && manualQuestion.trim()) {
                handleSubmit(undefined, manualQuestion);
                setManualQuestion("");
              }
            }}
            className="flex-1 bg-slate-900 border border-slate-700/80 rounded-lg px-3.5 py-2 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-colors shadow-inner"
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
            className="bg-blue-600 hover:bg-blue-700 text-white text-xs h-9 px-4 rounded-lg font-medium shadow-sm"
          >
            {isLoading ? "Thinking..." : "Ask AI ↵"}
          </Button>
        </div>

        {/* AI Answer Teleprompter Box */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 min-h-[220px] max-h-[360px] overflow-y-auto">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-400" />
              <span className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                Speaking Points (What to Say)
              </span>
              <span className="text-[10px] text-slate-500 bg-slate-800 px-2 py-0.5 rounded">
                Eye-Level Teleprompter
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={handleCopy}
                disabled={!completion}
                className="h-7 text-xs text-slate-400 hover:text-slate-100 hover:bg-slate-800"
              >
                {isCopied ? "✓ Copied" : "Copy"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleSave}
                disabled={!completion}
                className="h-7 text-xs text-slate-400 hover:text-slate-100 hover:bg-slate-800"
              >
                Save
              </Button>
            </div>
          </div>

          {/* Render Answer */}
          {completion ? (
            <div className="prose prose-invert max-w-none text-slate-200 text-[15px] leading-relaxed space-y-2">
              <ReactMarkdown>{completion}</ReactMarkdown>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-10 text-slate-500 space-y-2 text-center">
              <Bot className="w-8 h-8 opacity-40 text-slate-400" />
              <p className="text-sm">Speak into Google Meet or type below. Answer points will stream here at eye level.</p>
              <p className="text-xs text-slate-600">No scrolling needed — answers stay right next to your webcam.</p>
            </div>
          )}

          {/* Citations Preview if available */}
          {citations && citations.length > 0 && (
            <div className="mt-4 pt-3 border-t border-slate-800 flex items-center gap-2 text-xs text-amber-400/90">
              <span>📚 Sources used:</span>
              {citations.map((c, i) => (
                <span key={i} className="bg-amber-950/40 border border-amber-800/40 px-2 py-0.5 rounded text-[11px] text-amber-300">
                  {c.filename || c.source} {c.page ? `(p.${c.page})` : ''}
                </span>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* LOWER SECTION: TABS FOR TRANSCRIPTION, RECORDER & RESUME */}
      <section className="bg-white rounded-xl border border-slate-200 shadow-sm p-4">
        <div className="w-full">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-3 flex-wrap gap-2">
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg">
              <button
                type="button"
                onClick={() => setActiveTab("transcription")}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                  activeTab === "transcription"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                💬 Live Captions ({chatMessages.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("setup")}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                  activeTab === "setup"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                🎙️ Audio & Screen Setup
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("resume")}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                  activeTab === "resume"
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                📄 Resume & PDF
              </button>
            </div>

            {/* Manual Controls */}
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                onClick={() => handleSubmit(undefined, transcribedText)}
                disabled={isLoading || !transcribedText.trim()}
                className="bg-blue-600 hover:bg-blue-700 text-white text-xs h-8 px-4"
              >
                {isLoading ? "Generating..." : "Process Question (Ctrl+Enter)"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={clearTranscriptionChange}
                className="text-xs h-8 text-slate-600"
              >
                Clear
              </Button>
            </div>
          </div>

          {/* TAB 1: Live Captions */}
          {activeTab === "transcription" && (
            <div className="h-[220px]">
              <ChatTranscription
                messages={chatMessages}
                onClear={clearTranscriptionChange}
                className="h-full rounded-lg border border-slate-200 bg-slate-50"
              />
            </div>
          )}

          {/* TAB 2: Audio & Screen Share Setup */}
          {activeTab === "setup" && (
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
              <RecorderTranscriber addTextinTranscription={addTextinTranscription} />
            </div>
          )}

          {/* TAB 3: Resume / PDF Manager */}
          {activeTab === "resume" && (
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
              <p className="text-xs text-slate-600 mb-3">
                Upload your Resume or Interview prep notes. The RAG agent will query this knowledge base when specific questions are asked.
              </p>
              <PDFManager />
            </div>
          )}
        </div>
      </section>

      {/* PDF Modal if clicked */}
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
