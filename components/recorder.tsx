"use client";

import {
  LiveClient,
  LiveTranscriptionEvents,
  createClient,
} from "@deepgram/sdk";
import { useState, useEffect, useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Mic, MicOff, Monitor, Volume2, AlertCircle, Headphones } from "lucide-react";
import { transcriptionManager } from "@/lib/transcriptionManager";

export interface RecorderStatus {
  isConnected: boolean;
  isListening: boolean;
  audioLevel: number;
  captureMode: "call" | "mic" | null;
  error: string | null;
}

interface RecorderTranscriberProps {
  addTextinTranscription: (text: string, speaker?: "user" | "system" | "external") => void;
  onStatusChange?: (status: RecorderStatus) => void;
}

export default function RecorderTranscriber({
  addTextinTranscription,
  onStatusChange,
}: RecorderTranscriberProps) {
  const [isConnected, setIsConnected] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [includeMic, setIncludeMic] = useState(false);
  const [captureMode, setCaptureMode] = useState<"call" | "mic" | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [interimCaption, setInterimCaption] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isPreviewMinimized, setIsPreviewMinimized] = useState(true);
  const [screenVideoStream, setScreenVideoStream] = useState<MediaStream | null>(null);
  const [isDesktopApp, setIsDesktopApp] = useState(false);

  useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.userAgent.includes("InterviewCopilotDesktop")) {
      setIsDesktopApp(true);
    }
  }, []);

  const videoRef = useRef<HTMLVideoElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const connectionRef = useRef<LiveClient | null>(null);
  const activeStreamsRef = useRef<MediaStream[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const meterIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const keepAliveIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const pendingBlobsRef = useRef<Blob[]>([]);
  const isListeningRef = useRef(false);

  const addTextRef = useRef(addTextinTranscription);
  addTextRef.current = addTextinTranscription;

  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  useEffect(() => {
    onStatusChangeRef.current?.({
      isConnected,
      isListening,
      audioLevel,
      captureMode,
      error: errorMsg,
    });
  }, [isConnected, isListening, audioLevel, captureMode, errorMsg]);

  useEffect(() => {
    if (screenVideoStream && videoRef.current && !isPreviewMinimized) {
      videoRef.current.srcObject = screenVideoStream;
      videoRef.current.play().catch(() => {});
    }
  }, [screenVideoStream, isPreviewMinimized]);

  const stopRecording = useCallback(() => {
    if (meterIntervalRef.current) {
      clearInterval(meterIntervalRef.current);
      meterIntervalRef.current = null;
    }
    if (keepAliveIntervalRef.current) {
      clearInterval(keepAliveIntervalRef.current);
      keepAliveIntervalRef.current = null;
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.stop();
      } catch {}
    }
    mediaRecorderRef.current = null;

    if (connectionRef.current) {
      try {
        connectionRef.current.finish();
      } catch {}
      connectionRef.current = null;
    }

    activeStreamsRef.current.forEach((stream) => {
      stream.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
    });
    activeStreamsRef.current = [];

    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }

    pendingBlobsRef.current = [];
    isListeningRef.current = false;
    setScreenVideoStream(null);
    setIsConnected(false);
    setIsListening(false);
    setIsConnecting(false);
    setCaptureMode(null);
    setAudioLevel(0);
    setInterimCaption("");
  }, []);

  // Clean up on real page unload
  useEffect(() => {
    return () => {
      stopRecording();
    };
  }, [stopRecording]);

  const fetchDeepgramKey = async (): Promise<string> => {
    const storedPin = typeof window !== "undefined" ? localStorage.getItem("app_pin_auth") || "" : "";
    const res = await fetch("/api/deepgram", {
      method: "GET",
      headers: {
        "x-app-pin": storedPin,
      },
      cache: "no-store",
    });

    const data = await res.json();
    if (!res.ok || !data?.key) {
      throw new Error(data?.error || "Failed to fetch Deepgram transcription key.");
    }
    return data.key;
  };

  const setupAudioMeter = (audioCtx: AudioContext, sourceNode: AudioNode) => {
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    sourceNode.connect(analyser);

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    meterIntervalRef.current = setInterval(() => {
      analyser.getByteTimeDomainData(dataArray);
      let sumSquares = 0;
      for (let i = 0; i < bufferLength; i++) {
        const normalized = (dataArray[i] - 128) / 128;
        sumSquares += normalized * normalized;
      }
      const rms = Math.sqrt(sumSquares / bufferLength);
      const level = Math.min(100, Math.round(rms * 400));
      setAudioLevel(level);
    }, 100);
  };

  const startDeepgramStream = async (audioStreamToRecord: MediaStream, mode: "call" | "mic") => {
    const dgKey = await fetchDeepgramKey();
    const deepgram = createClient(dgKey);

    const connection = deepgram.listen.live({
      model: "nova-2",
      language: "en",
      interim_results: true,
      smart_format: true,
      punctuate: true,
      diarize: false,
      utterance_end_ms: 1000, // Deepgram requires >= 1000ms when vad_events/interim_results are enabled
      vad_events: true,
      endpointing: 250,
    });

    connectionRef.current = connection;

    const connectTimeout = setTimeout(() => {
      if (!isListeningRef.current) {
        stopRecording();
        setErrorMsg("Deepgram connection timed out. Check internet or Deepgram API key and try again.");
      }
    }, 10000);

    connection.on(LiveTranscriptionEvents.Open, () => {
      clearTimeout(connectTimeout);
      isListeningRef.current = true;
      setIsListening(true);
      setIsConnected(true);
      setIsConnecting(false);
      setCaptureMode(mode);

      // Flush any audio buffered while WebSocket was connecting
      while (pendingBlobsRef.current.length > 0) {
        const blob = pendingBlobsRef.current.shift();
        if (blob) {
          try {
            connection.send(blob);
          } catch {}
        }
      }

      // Send keepAlive every 5 seconds during silence so Deepgram never drops WebSocket
      keepAliveIntervalRef.current = setInterval(() => {
        try {
          if (isListeningRef.current && connectionRef.current) {
            connectionRef.current.keepAlive();
          }
        } catch {}
      }, 5000);
    });

    connection.on(LiveTranscriptionEvents.Transcript, (data) => {
      const alt = data?.channel?.alternatives?.[0];
      if (!alt) return;

      const caption =
        alt.words && alt.words.length > 0
          ? alt.words.map((w: any) => w.punctuated_word ?? w.word).join(" ")
          : alt.transcript || "";

      if (caption && caption.trim().length > 0) {
        if (data.is_final) {
          setInterimCaption("");
          const speaker = mode === "mic" ? "user" : "external";
          if (transcriptionManager.shouldAddTranscript(caption, true, speaker)) {
            addTextRef.current(caption, speaker);
          }
        } else {
          setInterimCaption(caption);
        }
      }
    });

    connection.on(LiveTranscriptionEvents.Error, (err: any) => {
      clearTimeout(connectTimeout);
      console.error("Deepgram error:", err);
      const detail = err?.message ? ` (${err.message})` : "";
      stopRecording();
      setErrorMsg(`Live transcription error${detail}. Check Deepgram key/credits or reconnect.`);
    });

    connection.on(LiveTranscriptionEvents.Close, () => {
      clearTimeout(connectTimeout);
      isListeningRef.current = false;
      setIsListening(false);
      setIsConnecting(false);
    });

    // Pick supported audio mime type for Chrome / Edge
    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
      ? "audio/webm;codecs=opus"
      : MediaRecorder.isTypeSupported("audio/webm")
      ? "audio/webm"
      : "";

    const recorder = mimeType
      ? new MediaRecorder(audioStreamToRecord, { mimeType })
      : new MediaRecorder(audioStreamToRecord);

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        if (isListeningRef.current && connectionRef.current) {
          try {
            connectionRef.current.send(e.data);
          } catch {}
        } else {
          pendingBlobsRef.current.push(e.data);
          if (pendingBlobsRef.current.length > 20) {
            pendingBlobsRef.current.shift();
          }
        }
      }
    };

    recorder.start(250);
    mediaRecorderRef.current = recorder;
  };

  const connectCallAudio = async () => {
    if (isConnected || isConnecting) {
      stopRecording();
      return;
    }

    setErrorMsg(null);
    setIsConnecting(true);

    try {
      // Request display media optimized for Meet/Zoom/Teams + Headphones
      const displayMedia = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 5 },
        },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          // @ts-ignore - Keep audio playing in user's headphones!
          suppressLocalAudioPlayback: false,
        },
        // @ts-ignore - Chrome/Edge hints for system audio
        systemAudio: "include",
        surfaceSwitching: "include",
        selfBrowserSurface: "exclude",
      });

      activeStreamsRef.current.push(displayMedia);

      const audioTracks = displayMedia.getAudioTracks();
      if (audioTracks.length === 0) {
        displayMedia.getTracks().forEach((t) => t.stop());
        activeStreamsRef.current = [];
        setIsConnecting(false);
        setErrorMsg(
          'No audio shared! Please tick "Also share tab audio" (for Chrome Tab) OR "Also share system audio" (for Entire Screen / Zoom & Teams Desktop App).'
        );
        return;
      }

      // Stop gracefully if user clicks Chrome's native "Stop sharing" bar
      displayMedia.getTracks().forEach((track) => {
        track.onended = () => {
          stopRecording();
        };
      });

      const videoTracks = displayMedia.getVideoTracks();
      if (videoTracks.length > 0) {
        setScreenVideoStream(new MediaStream(videoTracks));
      }

      // Build audio processing graph (handles system audio + optional mic mix + live level meter)
      const audioCtx = new AudioContext();
      audioContextRef.current = audioCtx;
      if (audioCtx.state === "suspended") {
        await audioCtx.resume();
      }

      const destination = audioCtx.createMediaStreamDestination();
      const systemSource = audioCtx.createMediaStreamSource(new MediaStream(audioTracks));
      systemSource.connect(destination);
      setupAudioMeter(audioCtx, systemSource);

      if (includeMic) {
        try {
          const micStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
          activeStreamsRef.current.push(micStream);
          const micSource = audioCtx.createMediaStreamSource(micStream);
          micSource.connect(destination);
        } catch (micErr) {
          console.warn("Could not include microphone:", micErr);
        }
      }

      await startDeepgramStream(destination.stream, "call");
    } catch (error: any) {
      console.error("Call audio connect error:", error);
      stopRecording();
      if (error?.name !== "AbortError" && error?.name !== "NotAllowedError") {
        setErrorMsg(error?.message || "Failed to connect call audio.");
      } else if (error?.name === "NotAllowedError") {
        setErrorMsg("Permission cancelled. Click Connect and select a Tab or Entire Screen with audio.");
      }
    }
  };

  const connectMicOnly = async () => {
    if (isConnected || isConnecting) {
      stopRecording();
      return;
    }

    setErrorMsg(null);
    setIsConnecting(true);

    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      activeStreamsRef.current.push(micStream);

      micStream.getTracks().forEach((track) => {
        track.onended = () => stopRecording();
      });

      const audioCtx = new AudioContext();
      audioContextRef.current = audioCtx;
      if (audioCtx.state === "suspended") {
        await audioCtx.resume();
      }

      const micSource = audioCtx.createMediaStreamSource(micStream);
      setupAudioMeter(audioCtx, micSource);

      await startDeepgramStream(micStream, "mic");
    } catch (error: any) {
      console.error("Mic connect error:", error);
      stopRecording();
      setErrorMsg(error?.message || "Could not access microphone.");
    }
  };

  return (
    <div className="w-full space-y-2.5">
      {/* Primary Action Buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          className={`flex-1 h-9 text-xs font-semibold text-white transition-colors ${
            isConnected
              ? "bg-red-600 hover:bg-red-700"
              : "bg-emerald-600 hover:bg-emerald-700"
          }`}
          size="sm"
          disabled={isConnecting}
          onClick={connectCallAudio}
        >
          {isConnecting ? (
            "Connecting Audio..."
          ) : isConnected ? (
            <span className="flex items-center gap-1.5">
              <MicOff className="h-3.5 w-3.5" />
              Disconnect Audio
            </span>
          ) : (
            <span className="flex items-center gap-1.5">
              <Monitor className="h-3.5 w-3.5" />
              Connect Call Audio (Meet / Zoom / Teams)
            </span>
          )}
        </Button>

        {!isConnected && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isConnecting}
            onClick={connectMicOnly}
            className="h-9 px-3 text-xs border-slate-200 text-slate-700 hover:bg-slate-100"
            title="Test transcription using only your microphone"
          >
            <Mic className="h-3.5 w-3.5 mr-1" />
            Mic Test
          </Button>
        )}
      </div>

      {/* Include Mic Checkbox */}
      {!isConnected && (
        <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={includeMic}
            onChange={(e) => setIncludeMic(e.target.checked)}
            className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
          />
          <span>Also include my Microphone (optional — leave unchecked to transcribe interviewer only)</span>
        </label>
      )}

      {/* Error Notice */}
      {errorMsg && (
        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-700 text-[11px] leading-snug">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Live Audio Signal Meter when Connected */}
      {isConnected && (
        <div className="p-2.5 rounded-lg bg-white border border-slate-200 space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="flex items-center gap-1.5 font-medium text-slate-700">
              <Volume2 className="w-3.5 h-3.5 text-emerald-600" />
              Audio Signal ({captureMode === "mic" ? "Microphone" : "System / Call"})
            </span>
            <span className={`font-medium ${audioLevel > 4 ? "text-emerald-600" : "text-amber-600"}`}>
              {audioLevel > 4 ? "● Receiving Audio" : "Waiting for speech..."}
            </span>
          </div>

          <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-100 rounded-full"
              style={{ width: `${Math.max(3, audioLevel)}%` }}
            />
          </div>

          {interimCaption && (
            <p className="text-[11px] text-slate-500 italic truncate">
              Hearing: &ldquo;{interimCaption}&rdquo;
            </p>
          )}
        </div>
      )}

      {/* Compact Guide for Zoom / Teams Desktop App + Headphones */}
      {isDesktopApp ? (
        <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-800 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold">
            <Headphones className="w-3.5 h-3.5" />
            <span>Desktop Ghost Mode Active — 1-Click Loopback Audio Ready</span>
          </div>
          <p className="text-emerald-700">
            Click <strong>Connect Call Audio</strong> above to automatically capture Zoom App, MS Teams App, and Browser audio (including headphones) with zero screen-share popup.
          </p>
        </div>
      ) : (
        <div className="p-2.5 rounded-lg bg-blue-50/70 border border-blue-200/70 text-[11px] text-slate-700 space-y-1">
          <div className="flex items-center gap-1.5 font-semibold text-blue-800">
            <Headphones className="w-3.5 h-3.5" />
            <span>Zoom / MS Teams Desktop &amp; Browser Setup:</span>
          </div>
          <ul className="list-disc pl-4 space-y-0.5 text-slate-600">
            <li>
              <strong>Google Meet / Zoom Web / Teams Web:</strong> Select{" "}
              <strong>&ldquo;Chrome Tab&rdquo;</strong> &rarr; pick meeting tab &rarr; tick{" "}
              <strong>&ldquo;Also share tab audio&rdquo;</strong>.
            </li>
            <li>
              <strong>Zoom App / MS Teams Desktop App (+ Headphones):</strong> Select{" "}
              <strong>&ldquo;Entire Screen&rdquo;</strong> &rarr; tick{" "}
              <strong>&ldquo;Also share system audio&rdquo;</strong>. (Windows does not capture audio from single app windows, only Entire Screen or Chrome Tab).
            </li>
          </ul>
        </div>
      )}

      {/* Optional Minimized Screen Share Preview */}
      {screenVideoStream && (
        <div className="p-2 border border-slate-200 rounded-lg bg-white">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-slate-600 flex items-center gap-1.5">
              <span className="w-2 h-2 bg-emerald-500 rounded-full animate-pulse"></span>
              Screen Capture Active
            </span>
            <button
              type="button"
              onClick={() => setIsPreviewMinimized(!isPreviewMinimized)}
              className="text-[11px] text-blue-600 hover:underline"
            >
              {isPreviewMinimized ? "Show Preview" : "Hide Preview"}
            </button>
          </div>
          {!isPreviewMinimized && (
            <video
              ref={videoRef}
              className="w-full h-36 mt-2 bg-black rounded object-contain"
              muted
              playsInline
              autoPlay
              controls={false}
            />
          )}
        </div>
      )}
    </div>
  );
}
