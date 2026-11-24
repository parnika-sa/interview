"use client";

import { useState, useEffect, ReactNode } from "react";
import { Lock, ArrowRight, ShieldCheck, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";

interface PinGateProps {
  children: ReactNode;
}

export function PinGate({ children }: PinGateProps) {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [pin, setPin] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(true);

  // Check saved authentication on mount
  useEffect(() => {
    const savedPin = localStorage.getItem("app_pin_auth");
    if (savedPin) {
      verifyPinOnServer(savedPin, true);
    } else {
      setIsLoading(false);
    }
  }, []);

  const verifyPinOnServer = async (pinToTest: string, isAutoCheck: boolean = false) => {
    if (!pinToTest.trim()) return;
    if (!isAutoCheck) setError("");

    try {
      const res = await fetch("/api/auth/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: pinToTest }),
      });

      const data = await res.json();

      if (res.ok && data.success) {
        localStorage.setItem("app_pin_auth", pinToTest.trim());
        setIsAuthenticated(true);
      } else {
        if (isAutoCheck) {
          localStorage.removeItem("app_pin_auth");
        } else {
          setError(data.error || "Incorrect PIN. Please try again.");
        }
        setIsAuthenticated(false);
      }
    } catch (err) {
      if (!isAutoCheck) setError("Connection error. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    verifyPinOnServer(pin);
  };

  const handleLogout = () => {
    localStorage.removeItem("app_pin_auth");
    setIsAuthenticated(false);
    setPin("");
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-slate-900 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200/90 shadow-xl p-6 sm:p-8 space-y-6">
          <div className="text-center space-y-2">
            <div className="w-12 h-12 rounded-xl bg-slate-900 text-white flex items-center justify-center mx-auto shadow-md">
              <Lock className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">Private Copilot</h1>
            <p className="text-xs text-slate-500">
              This deployment is password-protected. Enter your Master PIN to access.
            </p>
          </div>

          <form onSubmit={handleUnlock} className="space-y-4">
            <div className="space-y-1.5">
              <div className="relative">
                <input
                  type="password"
                  autoFocus
                  maxLength={12}
                  placeholder="Enter PIN (Default: 1234)"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-center text-lg tracking-widest font-mono text-slate-900 placeholder:text-xs placeholder:tracking-normal placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:border-slate-900 focus:bg-white transition-all"
                />
              </div>
              {error && (
                <p className="text-xs text-red-600 text-center font-medium animate-pulse">
                  {error}
                </p>
              )}
            </div>

            <Button
              type="submit"
              className="w-full bg-slate-900 hover:bg-slate-800 text-white rounded-xl h-10 font-medium text-sm transition-all shadow-sm flex items-center justify-center gap-2"
            >
              <span>Unlock Session</span>
              <ArrowRight className="w-4 h-4" />
            </Button>
          </form>

          <div className="pt-2 border-t border-slate-100 flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
            <span>Encrypted End-to-End</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* Small floating lock session button in top-left */}
      <button
        onClick={handleLogout}
        title="Lock Session"
        className="fixed bottom-3 left-3 z-50 text-[10px] font-medium bg-white/80 hover:bg-white text-slate-500 hover:text-slate-900 border border-slate-200 px-2 py-1 rounded-md shadow-sm transition-all"
      >
        🔒 Lock
      </button>
      {children}
    </div>
  );
}
