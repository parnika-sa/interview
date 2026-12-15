"use client";
import ReactMarkdown from "react-markdown";
import { Button } from "@/components/ui/button";
import RecorderTranscriber, { RecorderStatus } from "@/components/recorder";
import { useCallback, useEffect, useRef, useState } from "react";

import { FLAGS, HistoryData } from "@/lib/types";
import { InterviewProfileMode } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { PDFManager, PDFChunkItem } from "@/components/PDFManager";
import { PDFModal } from "@/components/PDFModal";
import { transcriptionManager, ChatMessage } from "@/lib/transcriptionManager";
import { ChatTranscription } from "@/components/ChatTranscription";
import { RefreshCw, EyeOff, Copy, Bookmark, AlertTriangle, RotateCcw, Mic, MicOff, FileText } from "lucide-react";

function selectRelevantPdfContext(question: string, chunks: PDFChunkItem[]): string {
  if (!chunks || chunks.length === 0) return "";
  const formattedAll = chunks
    .map((c) => `[${c.filename} p.${c.page}] ${c.content}`)
    .join("\n\n");

  if (formattedAll.length <= 6000) {
    return formattedAll;
  }

  const stopWords = new Set([
    "what", "when", "where", "which", "who", "whom", "whose", "why", "how",
    "is", "are", "was", "were", "the", "and", "for", "with", "that", "this",
    "from", "your", "you", "about", "tell", "can", "will", "have", "has"
  ]);
  const qTokens = question
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stopWords.has(w));

  const scored = chunks.map((chunk) => {
    const lower = chunk.content.toLowerCase();
    let score = 0;
    for (const token of qTokens) {
      if (lower.includes(token)) score += 1;
    }
    return { chunk, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored
    .slice(0, 4)
    .map((s) => `[${s.chunk.filename} p.${s.chunk.page}] ${s.chunk.content}`)
    .join("\n\n")
    .slice(0, 4500);
}

type WaitMode = "fast" | "balanced" | "manual";

function isSentenceLikelyIncomplete(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (/[?!]$/.test(clean)) return false;
  const wordCount = clean.split(/\s+/).length;
  if (wordCount < 5) return true;
  return /\b(and|or|but|so|because|about|in|at|for|to|of|with|that|which|who|when|where|why|how|if|like|tell me|what is|what are|do you|can you|could you|would you)\s*$/i.test(
    clean
  );
}

function computeSmartWaitMs(text: string, mode: WaitMode): number {
  const incomplete = isSentenceLikelyIncomplete(text);
  const endsWithQuestion = /\?\s*$/.test(text.trim());
  if (mode === "fast") {
    return incomplete ? 1700 : endsWithQuestion ? 950 : 1150;
  }
  // balanced (default) - waits gracefully across natural interviewer pauses & multi-part questions
  if (incomplete) return 2850;
  return endsWithQuestion ? 1800 : 2200;
}

interface CopilotProps {
  addInSavedData: (data: HistoryData) => void;
}

function useAICompletion() {
  const [completion, setCompletion] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [extractedQuestion, setExtractedQuestion] = useState<string>("");
  const [citations, setCitations] = useState<any[]>([]);
  const [modelUsed, setModelUsed] = useState<string>("");
  const [lastRequestPayload, setLastRequestPayload] = useState<any>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef<number>(0);

  const submitPrompt = useCallback(async (payload: {
    bg?: string;
    flag: FLAGS;
    prompt: string;
    modelProvider: "groq" | "claude";
    usePdfKnowledge: boolean;
    profileMode: InterviewProfileMode;
    pdfContext?: string;
    pdfCheckedLocally?: boolean;
  }) => {
    const cleanPrompt = payload.prompt.trim();
    if (!cleanPrompt) return;

    // Cancel any previous hung or in-flight request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const currentRequestId = ++requestIdRef.current;

    const timeoutId = setTimeout(() => {
      controller.abort(new Error("Request timed out after 35 seconds."));
    }, 35000);

    setLastRequestPayload({ ...payload, prompt: cleanPrompt });
    setIsLoading(true);
    setError(null);
    setCompletion("");
    setExtractedQuestion("");
    setCitations([]);
    setModelUsed("");

    try {
      const storedPin = typeof window !== "undefined" ? localStorage.getItem("app_pin_auth") || "" : "";
      const response = await fetch("/api/completion", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-app-pin": storedPin,
        },
        body: JSON.stringify({
          ...payload,
          prompt: cleanPrompt,
        }),
        signal: controller.signal,
      });

      if (currentRequestId !== requestIdRef.current) return;

      const usedHeader = response.headers.get("X-Model-Used");
      if (usedHeader) setModelUsed(usedHeader);

      if (!response.ok) {
        let errorMessage = `Request failed (HTTP ${response.status})`;
        try {
          const errorData = await response.json();
          if (errorData?.error) errorMessage = errorData.error;
        } catch {}
        throw new Error(errorMessage);
      }

      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      if (!reader) throw new Error("No response stream returned from server.");

      let fullRawText = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (currentRequestId !== requestIdRef.current) return;

        fullRawText += decoder.decode(value, { stream: true });

        const markerIdx = fullRawText.indexOf("---SOURCES---");
        if (markerIdx !== -1) {
          setCompletion(fullRawText.slice(0, markerIdx).trimEnd());
        } else {
          setCompletion(fullRawText);
        }
      }

      // Final flush + parse sources if present
      fullRawText += decoder.decode();
      const markerIdx = fullRawText.indexOf("---SOURCES---");
      if (markerIdx !== -1) {
        setCompletion(fullRawText.slice(0, markerIdx).trimEnd());
        const jsonPart = fullRawText.slice(markerIdx + "---SOURCES---".length).trim();
        if (jsonPart) {
          try {
            const parsed = JSON.parse(jsonPart);
            if (parsed.type === "citations") {
              setCitations(parsed.citations || []);
              if (parsed.extractedQuestion) {
                setExtractedQuestion(parsed.extractedQuestion);
              }
            }
          } catch (parseErr) {
            console.warn("Could not parse citations payload:", parseErr);
          }
        }
      }
    } catch (err: any) {
      if (currentRequestId !== requestIdRef.current) return;
      if (err?.name === "AbortError") {
        // Only show timeout error if it timed out rather than superseded
        if (controller.signal.reason instanceof Error && controller.signal.reason.message.includes("timed out")) {
          setError(controller.signal.reason.message);
        }
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to generate answer. Please retry.");
    } finally {
      clearTimeout(timeoutId);
      if (currentRequestId === requestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  const retryLast = useCallback(() => {
    if (lastRequestPayload) {
      submitPrompt(lastRequestPayload);
    }
  }, [lastRequestPayload, submitPrompt]);

  const stop = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    setIsLoading(false);
  }, []);

  return {
    completion,
    isLoading,
    error,
    submitPrompt,
    retryLast,
    stop,
    extractedQuestion,
    citations,
    modelUsed,
    lastQuestion: lastRequestPayload?.prompt || "",
  };
}

export function Copilot({ addInSavedData }: CopilotProps) {
  const [activeQuestionText, setActiveQuestionText] = useState<string>("");
  const [flag] = useState<FLAGS>(FLAGS.COPILOT);
  const [bg, setBg] = useState<string>("");
  const [profileMode, setProfileMode] = useState<InterviewProfileMode>("ielts");
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [stealthMode, setStealthMode] = useState<boolean>(false);
  const [waitMode, setWaitMode] = useState<WaitMode>("balanced");
  const [liveInterimText, setLiveInterimText] = useState<string>("");
  const [modelProvider, setModelProvider] = useState<"groq" | "claude">("groq");
  const [leftTab, setLeftTab] = useState<"captions" | "setup" | "resume">("captions");
  const [isCopied, setIsCopied] = useState(false);
  const [manualQuestion, setManualQuestion] = useState<string>("");

  // Load saved profile mode, wait mode, and background context
  useEffect(() => {
    try {
      const savedMode = localStorage.getItem("interview_profile_mode") as InterviewProfileMode | null;
      if (savedMode === "ielts" || savedMode === "tech" || savedMode === "custom") {
        setProfileMode(savedMode);
      }
      const savedWait = localStorage.getItem("interview_wait_mode") as WaitMode | null;
      if (savedWait === "fast" || savedWait === "balanced" || savedWait === "manual") {
        setWaitMode(savedWait);
      }
      const savedBg = localStorage.getItem("interview_bg_context");
      if (savedBg) setBg(savedBg);
    } catch {}
  }, []);

  const handleWaitModeChange = (mode: WaitMode) => {
    setWaitMode(mode);
    try {
      localStorage.setItem("interview_wait_mode", mode);
    } catch {}
  };

  const handleProfileModeChange = (mode: InterviewProfileMode) => {
    setProfileMode(mode);
    try {
      localStorage.setItem("interview_profile_mode", mode);
    } catch {}
  };

  const handleBgChange = (value: string) => {
    setBg(value);
    try {
      localStorage.setItem("interview_bg_context", value);
    } catch {}
  };

  // PDF RAG control states
  const [usePdfKnowledge, setUsePdfKnowledge] = useState<boolean>(true);
  const [pdfCount, setPdfCount] = useState<number>(0);
  const [pdfChunks, setPdfChunks] = useState<PDFChunkItem[]>([]);

  // Live recorder status (visible in top bar even when setup tab is hidden)
  const [recorderStatus, setRecorderStatus] = useState<RecorderStatus>({
    isConnected: false,
    isListening: false,
    isReconnecting: false,
    audioLevel: 0,
    captureMode: null,
    error: null,
  });

  const [pdfModal, setPdfModal] = useState<{
    isOpen: boolean;
    filename: string;
    page?: number;
    citation?: any;
  }>({
    isOpen: false,
    filename: "",
    page: undefined,
    citation: undefined,
  });

  const currentTurnBufferRef = useRef<string>("");
  const lastSpeechAtRef = useRef<number>(0);
  const lastSubmittedAtRef = useRef<number>(0);
  const lastProcessedTextRef = useRef<string>("");
  const isInterviewerSpeakingRef = useRef<boolean>(false);
  const autoProcessTimerRef = useRef<NodeJS.Timeout | null>(null);

  const {
    completion,
    isLoading,
    error,
    submitPrompt,
    retryLast,
    stop,
    extractedQuestion,
    citations,
    modelUsed,
    lastQuestion,
  } = useAICompletion();

  const triggerAnswer = useCallback(
    (questionText: string) => {
      const clean = questionText.trim();
      if (!clean) return;
      if (autoProcessTimerRef.current) {
        clearTimeout(autoProcessTimerRef.current);
        autoProcessTimerRef.current = null;
      }
      lastSubmittedAtRef.current = Date.now();
      lastProcessedTextRef.current = clean;
      setLiveInterimText("");
      const pdfActive = usePdfKnowledge && pdfCount > 0;
      const pdfCheckedLocally = pdfActive && pdfChunks.length > 0;
      const inlinePdfContext = pdfActive ? selectRelevantPdfContext(clean, pdfChunks) : "";
      submitPrompt({
        bg,
        flag,
        prompt: clean,
        modelProvider,
        usePdfKnowledge: pdfActive,
        profileMode,
        pdfContext: inlinePdfContext,
        pdfCheckedLocally,
      });
    },
    [bg, flag, modelProvider, pdfChunks, pdfCount, profileMode, submitPrompt, usePdfKnowledge]
  );

  const scheduleAutoTrigger = useCallback(() => {
    if (autoProcessTimerRef.current) {
      clearTimeout(autoProcessTimerRef.current);
      autoProcessTimerRef.current = null;
    }
    if (waitMode === "manual") return;

    const textToEvaluate = currentTurnBufferRef.current.trim();
    if (!textToEvaluate || textToEvaluate.split(/\s+/).length < 3) return;
    if (textToEvaluate === lastProcessedTextRef.current) return;

    const waitMs = computeSmartWaitMs(textToEvaluate, waitMode);
    autoProcessTimerRef.current = setTimeout(() => {
      // Do not interrupt while interviewer is actively speaking interim words
      if (isInterviewerSpeakingRef.current) {
        scheduleAutoTrigger();
        return;
      }
      const latestText = currentTurnBufferRef.current.trim();
      if (
        latestText.split(/\s+/).length >= 3 &&
        latestText !== lastProcessedTextRef.current
      ) {
        triggerAnswer(latestText);
      }
    }, waitMs);
  }, [triggerAnswer, waitMode]);

  const handleSpeechActivity = useCallback(
    (isSpeaking: boolean, interim?: string) => {
      isInterviewerSpeakingRef.current = isSpeaking;
      if (isSpeaking) {
        setLiveInterimText(interim || "");
        // Pause countdown whenever interviewer starts another phrase or 2nd question
        if (autoProcessTimerRef.current) {
          clearTimeout(autoProcessTimerRef.current);
          autoProcessTimerRef.current = null;
        }
      } else {
        setLiveInterimText("");
        scheduleAutoTrigger();
      }
    },
    [scheduleAutoTrigger]
  );

  // Handle incoming live transcription with gap-tolerant multi-question buffering
  const addTextinTranscription = useCallback(
    (text: string) => {
      const now = Date.now();
      const timeSinceLastSpeech = now - lastSpeechAtRef.current;
      const justTriggeredQuickFollowup =
        lastSubmittedAtRef.current > 0 && now - lastSubmittedAtRef.current <= 2200;
      const isFreshTurn =
        !currentTurnBufferRef.current ||
        (timeSinceLastSpeech > 6000 && !justTriggeredQuickFollowup) ||
        (lastSubmittedAtRef.current > lastSpeechAtRef.current && now - lastSubmittedAtRef.current > 2200);

      if (isFreshTurn) {
        currentTurnBufferRef.current = text.trim();
      } else {
        const combined = `${currentTurnBufferRef.current} ${text.trim()}`.trim();
        currentTurnBufferRef.current = combined.length > 750 ? combined.slice(-750) : combined;
      }

      lastSpeechAtRef.current = now;
      const latestTurnText = currentTurnBufferRef.current;

      setActiveQuestionText(latestTurnText);
      setChatMessages(transcriptionManager.getMessages());
      scheduleAutoTrigger();
    },
    [scheduleAutoTrigger]
  );

  // Keep completion serverless route warm to avoid Vercel cold-start latency
  useEffect(() => {
    const warmServer = () => {
      fetch("/api/completion", { method: "GET", cache: "no-store" }).catch(() => {});
    };
    warmServer();
    const intervalId = setInterval(warmServer, 180000);
    return () => clearInterval(intervalId);
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.code === "KeyC") {
        setStealthMode((prev) => !prev);
      }
      if (e.ctrlKey && e.key === "Enter") {
        e.preventDefault();
        if (activeQuestionText.trim()) {
          triggerAnswer(activeQuestionText);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeQuestionText, triggerAnswer]);

  const clearTranscriptionChange = () => {
    if (autoProcessTimerRef.current) {
      clearTimeout(autoProcessTimerRef.current);
    }
    currentTurnBufferRef.current = "";
    lastProcessedTextRef.current = "";
    lastSubmittedAtRef.current = 0;
    setActiveQuestionText("");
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
      tag: modelUsed || (modelProvider === "claude" ? "Claude" : "Groq"),
    });
  };

  if (stealthMode) {
    return (
      <button
        style={{
          position: "fixed",
          top: 12,
          right: 12,
          zIndex: 9999,
          background: "#ffffff",
          color: "#0f172a",
          borderRadius: "9999px",
          padding: "6px 14px",
          border: "1px solid #e2e8f0",
          cursor: "pointer",
          boxShadow: "0 4px 14px rgba(0,0,0,0.08)",
          fontSize: "12px",
          fontWeight: 600,
        }}
        title="Restore (Ctrl+Shift+C)"
        onClick={() => setStealthMode(false)}
      >
        👁️ Show Copilot
      </button>
    );
  }

  const displayQuestion = extractedQuestion || activeQuestionText || lastQuestion;

  return (
    <div className="w-full max-w-[1600px] mx-auto p-2 pt-1 min-h-[96vh] flex flex-col gap-2 bg-[#f8fafc]">
      {/* 2-SECTION SPLIT: LEFT (CONTROLS & QUESTION) vs RIGHT (EYE-LEVEL ANSWER) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 flex-1 items-start">
        {/* ================= LEFT SECTION (5 Cols) ================= */}
        <div className="lg:col-span-5 flex flex-col gap-2.5">
          {/* Top Unified Controls Bar */}
          <div className="bg-white border border-slate-200/90 rounded-xl p-2.5 shadow-sm flex items-center justify-between gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setLeftTab("setup")}
              className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs font-semibold transition-colors ${
                recorderStatus.isReconnecting
                  ? "bg-amber-50 text-amber-700 border border-amber-200"
                  : recorderStatus.isConnected
                  ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                  : "bg-slate-100 text-slate-600 border border-slate-200 hover:bg-slate-200/70"
              }`}
              title="Click to configure Meet / Zoom / Teams audio"
            >
              {recorderStatus.isReconnecting ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 text-amber-600 animate-spin" />
                  <span>Reconnecting</span>
                </>
              ) : recorderStatus.isConnected ? (
                <>
                  <Mic className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Audio Live</span>
                  <span
                    className={`w-2 h-2 rounded-full ${
                      recorderStatus.audioLevel > 4 ? "bg-emerald-500 animate-ping" : "bg-emerald-500"
                    }`}
                  />
                </>
              ) : (
                <>
                  <MicOff className="w-3.5 h-3.5 text-slate-400" />
                  <span>Connect Audio</span>
                </>
              )}
            </button>

            <div className="flex items-center gap-1.5 flex-wrap">
              {/* Model Selector */}
              <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-[11px]">
                <button
                  type="button"
                  onClick={() => setModelProvider("claude")}
                  className={`px-2 py-1 rounded-md font-medium transition-all ${
                    modelProvider === "claude"
                      ? "bg-white text-purple-700 shadow-sm font-semibold"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  🧠 Claude
                </button>
                <button
                  type="button"
                  onClick={() => setModelProvider("groq")}
                  className={`px-2 py-1 rounded-md font-medium transition-all ${
                    modelProvider === "groq"
                      ? "bg-white text-blue-700 shadow-sm font-semibold"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  ⚡ Groq
                </button>
              </div>

              {/* Smart Wait Mode Selector */}
              <div
                className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-[10px]"
                title="How long AI waits during interviewer pauses before answering"
              >
                <button
                  type="button"
                  onClick={() => handleWaitModeChange("fast")}
                  className={`px-1.5 py-1 rounded-md font-medium transition-all ${
                    waitMode === "fast"
                      ? "bg-white text-emerald-700 shadow-sm font-semibold"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                  title="Fast Auto (~1.1s pause)"
                >
                  ⚡1.1s
                </button>
                <button
                  type="button"
                  onClick={() => handleWaitModeChange("balanced")}
                  className={`px-1.5 py-1 rounded-md font-medium transition-all ${
                    waitMode === "balanced"
                      ? "bg-white text-blue-700 shadow-sm font-semibold"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                  title="Balanced Auto (~2.2s pause — waits for gaps & 2nd questions)"
                >
                  ⏳2.2s
                </button>
                <button
                  type="button"
                  onClick={() => handleWaitModeChange("manual")}
                  className={`px-1.5 py-1 rounded-md font-medium transition-all ${
                    waitMode === "manual"
                      ? "bg-white text-amber-700 shadow-sm font-semibold"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                  title="Manual Trigger Only (Press Answer Now or Ctrl+Enter)"
                >
                  ✋Manual
                </button>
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

          {/* Interview Profile Mode Selector (IELTS / Tech / Custom) */}
          <div className="bg-white border border-slate-200/90 rounded-xl p-1.5 shadow-sm flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold text-slate-500 pl-1.5 shrink-0">Mode:</span>
            <div className="flex items-center gap-1 flex-1">
              <button
                type="button"
                onClick={() => handleProfileModeChange("ielts")}
                className={`flex-1 py-1 px-2 rounded-lg text-[11px] font-medium transition-all ${
                  profileMode === "ielts"
                    ? "bg-blue-600 text-white shadow-sm font-semibold"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200/70"
                }`}
              >
                🛂 IELTS / Visa
              </button>
              <button
                type="button"
                onClick={() => handleProfileModeChange("tech")}
                className={`flex-1 py-1 px-2 rounded-lg text-[11px] font-medium transition-all ${
                  profileMode === "tech"
                    ? "bg-slate-900 text-white shadow-sm font-semibold"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200/70"
                }`}
              >
                💻 Tech / Dev
              </button>
              <button
                type="button"
                onClick={() => handleProfileModeChange("custom")}
                className={`flex-1 py-1 px-2 rounded-lg text-[11px] font-medium transition-all ${
                  profileMode === "custom"
                    ? "bg-purple-600 text-white shadow-sm font-semibold"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200/70"
                }`}
              >
                ✏️ Custom
              </button>
            </div>
          </div>

          {/* Interviewer Question Card */}
          <div className="bg-white border-2 border-blue-500/30 rounded-xl p-3.5 shadow-sm">
            <div className="flex items-center justify-between mb-1.5">
              <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-blue-600">
                <span className="w-2 h-2 rounded-full bg-blue-600"></span>
                Latest Question
              </div>
              <div className="flex items-center gap-2">
                {activeQuestionText && !isLoading && (
                  <button
                    type="button"
                    onClick={() => triggerAnswer(activeQuestionText)}
                    className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100"
                    title="Trigger answer immediately (Ctrl+Enter)"
                  >
                    ⚡ Answer Now
                  </button>
                )}
                {isLoading && (
                  <button
                    type="button"
                    onClick={stop}
                    className="flex items-center gap-1 text-[11px] text-amber-600 font-medium hover:text-red-600"
                  >
                    <RefreshCw className="w-3 h-3 animate-spin" />
                    Generating (Stop)
                  </button>
                )}
              </div>
            </div>
            <p className="text-sm font-semibold text-slate-900 leading-snug">
              {displayQuestion || liveInterimText ? (
                <>
                  {displayQuestion ? `"${displayQuestion}` : ""}
                  {liveInterimText ? (
                    <span className="text-slate-400 font-normal">
                      {displayQuestion ? ` ${liveInterimText}"` : `"${liveInterimText}..."`}
                    </span>
                  ) : (
                    displayQuestion ? `"` : ""
                  )}
                </>
              ) : (
                "Connect Audio or type a question below..."
              )}
            </p>
          </div>

          {/* Quick Offline Question Input Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-1.5 shadow-sm flex items-center gap-1.5">
            <input
              type="text"
              placeholder={
                profileMode === "ielts"
                  ? "Type question offline (e.g. Why did you choose this country?)..."
                  : "Type question offline (e.g. What is closure?)..."
              }
              value={manualQuestion}
              onChange={(e) => setManualQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && manualQuestion.trim()) {
                  const q = manualQuestion.trim();
                  setActiveQuestionText(q);
                  triggerAnswer(q);
                  setManualQuestion("");
                }
              }}
              className="flex-1 bg-transparent px-2.5 py-1 text-xs text-slate-800 placeholder-slate-400 focus:outline-none"
            />
            <Button
              size="sm"
              onClick={() => {
                if (manualQuestion.trim()) {
                  const q = manualQuestion.trim();
                  setActiveQuestionText(q);
                  triggerAnswer(q);
                  setManualQuestion("");
                }
              }}
              disabled={!manualQuestion.trim()}
              className="bg-blue-600 hover:bg-blue-700 text-white text-xs h-7 px-3 rounded-lg font-medium shadow-none shrink-0"
            >
              Ask ↵
            </Button>
          </div>

          {/* Left Tabs (Always-Mounted Children so Audio/PDF state never resets!) */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-2.5 flex-1 flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2 mb-2 gap-1 flex-wrap">
              <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => setLeftTab("captions")}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all ${
                    leftTab === "captions"
                      ? "bg-white text-slate-900 shadow-sm font-semibold"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  💬 Captions ({chatMessages.length})
                </button>
                <button
                  type="button"
                  onClick={() => setLeftTab("setup")}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all flex items-center gap-1 ${
                    leftTab === "setup"
                      ? "bg-white text-slate-900 shadow-sm font-semibold"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  🎙️ Audio
                  {recorderStatus.isConnected && (
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setLeftTab("resume")}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all flex items-center gap-1 ${
                    leftTab === "resume"
                      ? "bg-white text-slate-900 shadow-sm font-semibold"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  📄 PDFs ({pdfCount})
                  {usePdfKnowledge && pdfCount > 0 && (
                    <span className="w-1.5 h-1.5 rounded-full bg-blue-500"></span>
                  )}
                </button>
              </div>

              {leftTab === "captions" && (
                <button
                  type="button"
                  onClick={clearTranscriptionChange}
                  className="text-[11px] text-slate-400 hover:text-red-600 transition-colors"
                >
                  Clear
                </button>
              )}
            </div>

            {/* TAB CONTENTS (Kept mounted via CSS hidden so Deepgram stream never drops!) */}
            <div className="flex-1 min-h-[240px]">
              <div className={leftTab === "captions" ? "block" : "hidden"}>
                <ChatTranscription
                  messages={chatMessages}
                  onClear={clearTranscriptionChange}
                  className="h-[240px] rounded-lg border border-slate-100 bg-slate-50/50"
                />
              </div>

              <div className={leftTab === "setup" ? "block" : "hidden"}>
                <div className="p-2 bg-slate-50 rounded-lg border border-slate-100">
                  <RecorderTranscriber
                    addTextinTranscription={addTextinTranscription}
                    onSpeechActivity={handleSpeechActivity}
                    onStatusChange={setRecorderStatus}
                  />
                </div>
              </div>

              <div className={leftTab === "resume" ? "block space-y-2.5" : "hidden"}>
                <div className="border border-slate-200 rounded-lg p-2.5 bg-white space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-800">
                      👤 Candidate Profile / Role Context (0ms Instant)
                    </span>
                    {bg && (
                      <button
                        type="button"
                        onClick={() => handleBgChange("")}
                        className="text-[11px] text-red-500 hover:underline"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={3}
                    value={bg}
                    onChange={(e) => handleBgChange(e.target.value)}
                    placeholder={
                      profileMode === "ielts"
                        ? "e.g. Name: Maneet Singh, Applying for Canada Study Visa, Course: Diploma in Business at Seneca College, Sponsor: Father..."
                        : "Optional role, key details, or background facts for AI to include..."
                    }
                    className="w-full text-xs p-2 rounded-md border border-slate-200 bg-slate-50 focus:bg-white focus:outline-none focus:border-blue-500 text-slate-800 placeholder-slate-400"
                  />
                </div>
                <PDFManager
                  usePdfKnowledge={usePdfKnowledge}
                  onTogglePdfKnowledge={setUsePdfKnowledge}
                  onFilesCountChange={setPdfCount}
                  onChunksChange={setPdfChunks}
                />
              </div>
            </div>
          </div>
        </div>

        {/* ================= RIGHT SECTION (7 Cols): Eye-Level Spoken Answer ================= */}
        <div className="lg:col-span-7 flex flex-col">
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 min-h-[580px] flex flex-col">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 pb-2.5 mb-3">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-md bg-emerald-50 text-emerald-600 flex items-center justify-center text-xs font-bold border border-emerald-200">
                  ⚡
                </span>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                    Spoken Answer (Say This Out Loud)
                  </h2>
                  {modelUsed && (
                    <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
                      {modelUsed}
                    </span>
                  )}
                  <span
                    className={`text-[10px] font-medium px-2 py-0.5 rounded-full border flex items-center gap-1 ${
                      usePdfKnowledge && pdfCount > 0
                        ? "bg-blue-50 text-blue-700 border-blue-200"
                        : "bg-slate-50 text-slate-400 border-slate-200"
                    }`}
                  >
                    <FileText className="w-2.5 h-2.5" />
                    {usePdfKnowledge && pdfCount > 0 ? `${pdfCount} PDF Active` : "PDF Off"}
                  </span>
                </div>
              </div>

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

            {/* Visible Error Banner with Retry */}
            {error && (
              <div className="mb-3 p-3 rounded-lg bg-red-50 border border-red-200 flex items-center justify-between gap-3">
                <div className="flex items-start gap-2 text-xs text-red-700">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">Response Error</p>
                    <p className="text-red-600">{error}</p>
                  </div>
                </div>
                <Button
                  size="sm"
                  onClick={retryLast}
                  className="h-7 px-3 text-xs bg-red-600 hover:bg-red-700 text-white shrink-0"
                >
                  <RotateCcw className="w-3 h-3 mr-1" />
                  Retry
                </Button>
              </div>
            )}

            {/* Answer Body */}
            <div className="flex-1 overflow-y-auto pr-1">
              {completion ? (
                <div className="prose prose-slate max-w-none text-[15px] leading-relaxed text-slate-800 space-y-2">
                  <ReactMarkdown>{completion}</ReactMarkdown>
                </div>
              ) : isLoading ? (
                <div className="h-full flex flex-col items-center justify-center text-slate-400 py-20 text-center space-y-2">
                  <RefreshCw className="w-7 h-7 animate-spin text-blue-600" />
                  <p className="text-sm font-medium text-slate-600">Generating speaking points...</p>
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-slate-400 py-20 text-center space-y-2">
                  <div className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 text-lg">
                    💬
                  </div>
                  <p className="text-sm font-medium text-slate-600">
                    Answers will appear here right at eye level.
                  </p>
                  <p className="text-xs text-slate-400 max-w-sm">
                    Works with Google Meet, Zoom (Web &amp; Desktop), and MS Teams. Switch tabs freely without dropping audio.
                  </p>
                </div>
              )}
            </div>

            {/* Sources / Citations footer */}
            {citations && citations.length > 0 && (
              <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center gap-2 flex-wrap text-xs text-slate-500">
                <span className="font-semibold text-slate-700">📚 Sources:</span>
                {citations.map((c, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      if (c.sourceType === "pdf") {
                        setPdfModal({
                          isOpen: true,
                          filename: c.filename || c.source,
                          page: c.page,
                          citation: c,
                        });
                      } else if (c.url) {
                        window.open(c.url, "_blank", "noopener,noreferrer");
                      }
                    }}
                    className="bg-slate-100 hover:bg-slate-200 text-slate-700 px-2 py-0.5 rounded text-[11px] border border-slate-200 transition-colors"
                  >
                    {c.filename || c.source} {c.page ? `(p.${c.page})` : ""}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* PDF Modal */}
      <PDFModal
        isOpen={pdfModal.isOpen}
        onClose={() => setPdfModal({ isOpen: false, filename: "" })}
        filename={pdfModal.filename}
        page={pdfModal.page}
        citation={pdfModal.citation}
      />
    </div>
  );
}
