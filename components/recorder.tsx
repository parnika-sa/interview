"use client";

import {
  LiveClient,
  LiveTranscriptionEvents,
  createClient,
} from "@deepgram/sdk";
import { useState, useEffect, useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Mic, MicOff, Monitor, Volume2, AlertCircle, Headphones, RefreshCw } from "lucide-react";
import { transcriptionManager } from "@/lib/transcriptionManager";

export interface RecorderStatus {
  isConnected: boolean;
  isListening: boolean;
  isReconnecting: boolean;
  audioLevel: number;
  captureMode: "call" | "mic" | null;
  error: string | null;
}

interface RecorderTranscriberProps {
  addTextinTranscription: (text: string, speaker?: "user" | "system" | "external") => void;
  onSpeechActivity?: (isSpeaking: boolean, interimText?: string) => void;
  onStatusChange?: (status: RecorderStatus) => void;
}

export default function RecorderTranscriber({
  addTextinTranscription,
  onSpeechActivity,
  onStatusChange,
}: RecorderTranscriberProps) {
  const [isConnected, setIsConnected] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [includeMic, setIncludeMic] = useState(false);
  const [captureMode, setCaptureMode] = useState<"call" | "mic" | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [interimCaption, setInterimCaption] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isPreviewMinimized, setIsPreviewMinimized] = useState(true);
  const [screenVideoStream, setScreenVideoStream] = useState<MediaStream | null>(null);
  const [isDesktopApp, setIsDesktopApp] = useState(false);
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>("");

  useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.userAgent.includes("InterviewCopilotDesktop")) {
      setIsDesktopApp(true);
    }
    try {
      const savedMic = localStorage.getItem("preferred_mic_device_id");
      if (savedMic) setSelectedMicId(savedMic);
    } catch {}
  }, []);

  const refreshMicDevices = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === "audioinput");
      setMicDevices(inputs);
    } catch {}
  }, []);

  useEffect(() => {
    refreshMicDevices();
    if (typeof navigator !== "undefined" && navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener("devicechange", refreshMicDevices);
      return () => navigator.mediaDevices.removeEventListener("devicechange", refreshMicDevices);
    }
  }, [refreshMicDevices]);

  const videoRef = useRef<HTMLVideoElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const connectionRef = useRef<LiveClient | null>(null);
  const activeStreamsRef = useRef<MediaStream[]>([]);
  const deepgramInputStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const meterIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const keepAliveIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const connectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const healthyTimerRef = useRef<NodeJS.Timeout | null>(null);
  const reconnectTimerRef = useRef<NodeJS.Timeout | null>(null);
  const reconnectAttemptsRef = useRef<number>(0);
  const manualStopRef = useRef<boolean>(false);
  const captureModeRef = useRef<"call" | "mic" | null>(null);
  const sendChainRef = useRef<Promise<void>>(Promise.resolve());
  const lastChunkSentAtRef = useRef<number>(0);
  const lastDisconnectReasonRef = useRef<string>("");
  const isListeningRef = useRef(false);

  const addTextRef = useRef(addTextinTranscription);
  addTextRef.current = addTextinTranscription;

  const onSpeechActivityRef = useRef(onSpeechActivity);
  onSpeechActivityRef.current = onSpeechActivity;

  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  useEffect(() => {
    onStatusChangeRef.current?.({
      isConnected,
      isListening,
      isReconnecting,
      audioLevel,
      captureMode,
      error: errorMsg,
    });
  }, [isConnected, isListening, isReconnecting, audioLevel, captureMode, errorMsg]);

  useEffect(() => {
    if (screenVideoStream && videoRef.current && !isPreviewMinimized) {
      videoRef.current.srcObject = screenVideoStream;
      videoRef.current.play().catch(() => {});
    }
  }, [screenVideoStream, isPreviewMinimized]);

  const cleanupTransportOnly = useCallback(() => {
    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }
    if (healthyTimerRef.current) {
      clearTimeout(healthyTimerRef.current);
      healthyTimerRef.current = null;
    }
    if (keepAliveIntervalRef.current) {
      clearInterval(keepAliveIntervalRef.current);
      keepAliveIntervalRef.current = null;
    }

    if (mediaRecorderRef.current) {
      try {
        mediaRecorderRef.current.ondataavailable = null;
        mediaRecorderRef.current.onerror = null;
        if (mediaRecorderRef.current.state !== "inactive") {
          mediaRecorderRef.current.stop();
        }
      } catch {}
    }
    mediaRecorderRef.current = null;

    if (connectionRef.current) {
      try {
        connectionRef.current.finish();
      } catch {}
      connectionRef.current = null;
    }

    sendChainRef.current = Promise.resolve();
    isListeningRef.current = false;
  }, []);

  const stopRecording = useCallback(() => {
    manualStopRef.current = true;

    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    reconnectAttemptsRef.current = 0;

    if (meterIntervalRef.current) {
      clearInterval(meterIntervalRef.current);
      meterIntervalRef.current = null;
    }

    cleanupTransportOnly();

    activeStreamsRef.current.forEach((stream) => {
      stream.getTracks().forEach((track) => {
        track.onended = null;
        track.onmute = null;
        track.onunmute = null;
        track.stop();
      });
    });
    activeStreamsRef.current = [];
    deepgramInputStreamRef.current = null;

    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }

    captureModeRef.current = null;
    setScreenVideoStream(null);
    setIsConnected(false);
    setIsListening(false);
    setIsConnecting(false);
    setIsReconnecting(false);
    setCaptureMode(null);
    setAudioLevel(0);
    setInterimCaption("");
    onSpeechActivityRef.current?.(false, "");
  }, [cleanupTransportOnly]);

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
    // Keep a silent sink connected so Chromium doesn't suspend AudioContext when window hides
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    sourceNode.connect(silentGain);
    silentGain.connect(audioCtx.destination);

    audioCtx.onstatechange = () => {
      if (audioCtx.state === "suspended" && !manualStopRef.current) {
        audioCtx.resume().catch(() => {});
      }
    };

    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    sourceNode.connect(analyser);

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    meterIntervalRef.current = setInterval(() => {
      if (audioCtx.state === "suspended" && !manualStopRef.current) {
        audioCtx.resume().catch(() => {});
      }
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

  const acquireMicStream = async (): Promise<MediaStream> => {
    const baseConstraints: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedMicId ? { ...baseConstraints, deviceId: { exact: selectedMicId } } : baseConstraints,
      });
      refreshMicDevices();
      return stream;
    } catch (err: any) {
      if (selectedMicId && (err?.name === "OverconstrainedError" || err?.name === "NotFoundError")) {
        // Selected device unplugged; fall back cleanly to system default mic
        const fallback = await navigator.mediaDevices.getUserMedia({ audio: baseConstraints });
        refreshMicDevices();
        return fallback;
      }
      throw err;
    }
  };

  const startDeepgramStream = useCallback(
    async (audioStreamToRecord: MediaStream, mode: "call" | "mic") => {
      // Clean any prior transport before opening a fresh WebSocket + MediaRecorder
      cleanupTransportOnly();

      const liveAudioTracks = audioStreamToRecord.getAudioTracks().filter((t) => t.readyState === "live");
      if (liveAudioTracks.length === 0) {
        stopRecording();
        setErrorMsg("Audio input track ended. Reconnect audio or check your microphone.");
        return;
      }

      deepgramInputStreamRef.current = audioStreamToRecord;
      captureModeRef.current = mode;

      const dgKey = await fetchDeepgramKey();
      if (manualStopRef.current) return;
      const deepgram = createClient(dgKey);

      const connection = deepgram.listen.live({
        model: "nova-2",
        language: "en",
        interim_results: true,
        smart_format: true,
        punctuate: true,
        diarize: false,
        utterance_end_ms: 1000,
        vad_events: true,
        endpointing: 500,
      });

      connectionRef.current = connection;
      let socketClosedUnexpectedly = false;

      const clearTimersForSocket = () => {
        if (connectTimeoutRef.current) {
          clearTimeout(connectTimeoutRef.current);
          connectTimeoutRef.current = null;
        }
        if (healthyTimerRef.current) {
          clearTimeout(healthyTimerRef.current);
          healthyTimerRef.current = null;
        }
      };

      const scheduleReconnect = (reason?: string) => {
        if (manualStopRef.current) return;
        if (reason) lastDisconnectReasonRef.current = reason;

        const stream = deepgramInputStreamRef.current;
        const activeMode = captureModeRef.current;
        const hasLiveTrack = stream?.getAudioTracks().some((t) => t.readyState === "live");

        if (!stream || !activeMode || !hasLiveTrack) {
          stopRecording();
          setErrorMsg("Audio stream stopped (device/tab ended). Please click Connect again.");
          return;
        }

        if (reconnectAttemptsRef.current >= 3) {
          const detail = lastDisconnectReasonRef.current ? ` (${lastDisconnectReasonRef.current})` : "";
          stopRecording();
          setErrorMsg(
            `Transcription stream disconnected repeatedly${detail}. Check internet/Deepgram credits or try Connect Call Audio.`
          );
          return;
        }

        const attempt = ++reconnectAttemptsRef.current;
        const delayMs = Math.min(4000, 1000 * attempt);
        setIsListening(false);
        setIsConnecting(false);
        setIsReconnecting(true);
        setErrorMsg(null);

        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = setTimeout(() => {
          if (manualStopRef.current) return;
          startDeepgramStream(stream, activeMode).catch((err) => {
            console.warn("Deepgram reconnect attempt failed:", err);
            scheduleReconnect(err?.message || "Reconnect failed");
          });
        }, delayMs);
      };

      connectTimeoutRef.current = setTimeout(() => {
        if (!isListeningRef.current && !manualStopRef.current && !socketClosedUnexpectedly) {
          socketClosedUnexpectedly = true;
          cleanupTransportOnly();
          scheduleReconnect("Connection timed out (18s)");
        }
      }, 18000);

      connection.on(LiveTranscriptionEvents.Open, () => {
        if (connectTimeoutRef.current) {
          clearTimeout(connectTimeoutRef.current);
          connectTimeoutRef.current = null;
        }
        if (connectionRef.current !== connection || manualStopRef.current) return;

        isListeningRef.current = true;
        setIsListening(true);
        setIsConnected(true);
        setIsConnecting(false);
        setIsReconnecting(false);
        setCaptureMode(mode);
        setErrorMsg(null);
        lastChunkSentAtRef.current = Date.now();

        // Only clear retry counter once socket stays healthy for 15s (prevents infinite 5s loops)
        if (healthyTimerRef.current) clearTimeout(healthyTimerRef.current);
        healthyTimerRef.current = setTimeout(() => {
          if (isListeningRef.current && connectionRef.current === connection) {
            reconnectAttemptsRef.current = 0;
            lastDisconnectReasonRef.current = "";
          }
        }, 15000);

        // Start MediaRecorder ONLY AFTER WebSocket is OPEN so the WebM EBML header (0x1A 45 DF A3)
        // is guaranteed to be the very first bytes received by Deepgram.
        const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "";

        try {
          const recorder = mimeType
            ? new MediaRecorder(audioStreamToRecord, { mimeType })
            : new MediaRecorder(audioStreamToRecord);

          recorder.ondataavailable = (e) => {
            if (!e.data || e.data.size === 0) return;
            // Serialize Blob->ArrayBuffer conversion so split header chunks (e.g. 1-byte 0x1a + 5KB header) stay in strict order
            sendChainRef.current = sendChainRef.current
              .then(async () => {
                if (!isListeningRef.current || connectionRef.current !== connection) return;
                const client = connection as any;
                if (client.getReadyState && client.getReadyState() !== 1) return;
                const buf = await e.data.arrayBuffer();
                if (isListeningRef.current && connectionRef.current === connection && (!client.getReadyState || client.getReadyState() === 1)) {
                  client.send(buf);
                  lastChunkSentAtRef.current = Date.now();
                }
              })
              .catch(() => {});
          };

          recorder.onerror = (ev: any) => {
            console.warn("MediaRecorder error:", ev?.error || ev);
          };

          recorder.start(250);
          mediaRecorderRef.current = recorder;
        } catch (recErr: any) {
          console.error("Failed to start MediaRecorder:", recErr);
          stopRecording();
          setErrorMsg(recErr?.message || "Could not start browser audio recorder.");
          return;
        }

        if (keepAliveIntervalRef.current) clearInterval(keepAliveIntervalRef.current);
        keepAliveIntervalRef.current = setInterval(() => {
          try {
            const client = connectionRef.current as any;
            if (
              isListeningRef.current &&
              client &&
              client === connection &&
              (!client.getReadyState || client.getReadyState() === 1) &&
              Date.now() - lastChunkSentAtRef.current > 3500
            ) {
              client.keepAlive();
            }
          } catch {}
        }, 4000);
      });

      connection.on(LiveTranscriptionEvents.Transcript, (data) => {
        const alt = data?.channel?.alternatives?.[0];
        if (!alt) return;

        // First real transcript confirms healthy session immediately
        reconnectAttemptsRef.current = 0;

        const caption =
          alt.words && alt.words.length > 0
            ? alt.words.map((w: any) => w.punctuated_word ?? w.word).join(" ")
            : alt.transcript || "";

        if (caption && caption.trim().length > 0) {
          if (data.is_final) {
            setInterimCaption("");
            onSpeechActivityRef.current?.(false, "");
            const speaker = mode === "mic" ? "user" : "external";
            if (transcriptionManager.shouldAddTranscript(caption, true, speaker)) {
              addTextRef.current(caption, speaker);
            }
          } else {
            setInterimCaption(caption);
            onSpeechActivityRef.current?.(true, caption);
          }
        }
      });

      connection.on(LiveTranscriptionEvents.UtteranceEnd, () => {
        onSpeechActivityRef.current?.(false, "");
      });

      connection.on(LiveTranscriptionEvents.Error, (err: any) => {
        clearTimersForSocket();
        console.error("Deepgram error:", err);
        if (manualStopRef.current || socketClosedUnexpectedly || connectionRef.current !== connection) return;
        const msg = String(err?.message || "WebSocket error");
        if (msg.includes("401") || msg.includes("402") || msg.includes("403")) {
          stopRecording();
          setErrorMsg(`Deepgram auth/credits error (${msg}). Check Deepgram API key/credits.`);
          return;
        }
        socketClosedUnexpectedly = true;
        cleanupTransportOnly();
        scheduleReconnect(msg);
      });

      connection.on(LiveTranscriptionEvents.Close, (ev: any) => {
        clearTimersForSocket();
        isListeningRef.current = false;
        setIsListening(false);
        setIsConnecting(false);
        const closeDetail = ev?.code ? `code ${ev.code}${ev.reason ? `: ${ev.reason}` : ""}` : "connection closed";
        if (!manualStopRef.current && !socketClosedUnexpectedly && connectionRef.current === connection) {
          socketClosedUnexpectedly = true;
          cleanupTransportOnly();
          scheduleReconnect(closeDetail);
        }
      });
    },
    [cleanupTransportOnly, stopRecording]
  );

  const connectCallAudio = async () => {
    if (isConnected || isConnecting || isReconnecting) {
      stopRecording();
      return;
    }

    manualStopRef.current = false;
    setErrorMsg(null);
    setIsConnecting(true);

    try {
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

      displayMedia.getTracks().forEach((track) => {
        track.onended = () => {
          stopRecording();
        };
      });

      const videoTracks = displayMedia.getVideoTracks();
      if (videoTracks.length > 0) {
        setScreenVideoStream(new MediaStream(videoTracks));
      }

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
          const micStream = await acquireMicStream();
          activeStreamsRef.current.push(micStream);
          micStream.getAudioTracks().forEach((t) => {
            t.onmute = () => setErrorMsg("Warning: Microphone muted by OS or call app (Call audio is still active).");
            t.onended = () => setErrorMsg("Warning: Microphone disconnected (Call audio is still active).");
          });
          const micSource = audioCtx.createMediaStreamSource(micStream);
          micSource.connect(destination);
        } catch (micErr: any) {
          console.warn("Could not include microphone:", micErr);
          setErrorMsg(`Call audio connected, but mic skipped: ${micErr?.message || "Permission/device unavailable"}`);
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
    if (isConnected || isConnecting || isReconnecting) {
      stopRecording();
      return;
    }

    manualStopRef.current = false;
    setErrorMsg(null);
    setIsConnecting(true);

    try {
      const micStream = await acquireMicStream();
      activeStreamsRef.current.push(micStream);

      micStream.getAudioTracks().forEach((track) => {
        track.onended = () => {
          stopRecording();
          setErrorMsg("Microphone disconnected or switched by OS. Select your mic and reconnect.");
        };
        track.onmute = () => {
          setErrorMsg("Microphone muted/blocked by Windows or another call app (Zoom/Meet exclusive mode).");
        };
        track.onunmute = () => {
          setErrorMsg(null);
        };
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
            isConnected || isReconnecting
              ? "bg-red-600 hover:bg-red-700"
              : "bg-emerald-600 hover:bg-emerald-700"
          }`}
          size="sm"
          disabled={isConnecting}
          onClick={connectCallAudio}
        >
          {isConnecting ? (
            "Connecting Audio..."
          ) : isReconnecting ? (
            <span className="flex items-center gap-1.5">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              Reconnecting... (Click to Stop)
            </span>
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

        {!isConnected && !isReconnecting && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isConnecting}
            onClick={connectMicOnly}
            className="h-9 px-3 text-xs border-slate-200 text-slate-700 hover:bg-slate-100"
            title="Capture live audio from selected microphone (speaker/in-person mode)"
          >
            <Mic className="h-3.5 w-3.5 mr-1" />
            Mic Mode
          </Button>
        )}
      </div>

      {/* Microphone Selector + Include Mic Option */}
      {!isConnected && !isReconnecting && (
        <div className="space-y-1.5">
          {micDevices.length > 0 && (
            <div className="flex items-center gap-2 text-[11px]">
              <label htmlFor="micSelect" className="text-slate-500 font-medium shrink-0">
                Mic Device:
              </label>
              <select
                id="micSelect"
                value={selectedMicId}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedMicId(val);
                  try {
                    localStorage.setItem("preferred_mic_device_id", val);
                  } catch {}
                }}
                className="flex-1 bg-white border border-slate-200 rounded-md px-2 py-1 text-[11px] text-slate-700 focus:outline-none focus:border-blue-500"
              >
                <option value="">System Default Microphone</option>
                {micDevices.map((d, idx) => (
                  <option key={d.deviceId || idx} value={d.deviceId}>
                    {d.label || `Microphone ${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>
          )}

          <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeMic}
              onChange={(e) => setIncludeMic(e.target.checked)}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            <span>Also include my Microphone (optional — leave unchecked for interviewer audio only)</span>
          </label>
        </div>
      )}

      {/* Error / Warning Notice */}
      {errorMsg && (
        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-700 text-[11px] leading-snug">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Live Audio Signal Meter when Connected */}
      {(isConnected || isReconnecting) && (
        <div className="p-2.5 rounded-lg bg-white border border-slate-200 space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="flex items-center gap-1.5 font-medium text-slate-700">
              <Volume2 className="w-3.5 h-3.5 text-emerald-600" />
              Audio Signal ({captureMode === "mic" ? "Microphone" : "System / Call"})
            </span>
            <span
              className={`font-medium ${
                isReconnecting
                  ? "text-amber-600"
                  : audioLevel > 4
                  ? "text-emerald-600"
                  : "text-amber-600"
              }`}
            >
              {isReconnecting
                ? "↻ Reconnecting stream..."
                : audioLevel > 4
                ? "● Receiving Audio"
                : "Waiting for speech..."}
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
            <span>Desktop Shield Active — 1-Click Loopback Audio Ready</span>
          </div>
          <p className="text-emerald-700">
            Click <strong>Connect Call Audio</strong> above to capture Zoom/Teams/Browser audio directly (even with headphones). Use <strong>Mic Mode</strong> only if call audio is on external speakers.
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
              <strong>&ldquo;Also share system audio&rdquo;</strong>.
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
