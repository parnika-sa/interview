"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Trash2, RefreshCw, Upload, FileText } from "lucide-react";

export interface StoredPDF {
  filename: string;
  chunkCount: number;
  uploadDate?: string;
}

export interface PDFChunkItem {
  filename: string;
  page: number;
  chunkIndex: number;
  content: string;
}

interface PDFManagerProps {
  usePdfKnowledge: boolean;
  onTogglePdfKnowledge: (enabled: boolean) => void;
  onFilesCountChange?: (count: number) => void;
  onChunksChange?: (chunks: PDFChunkItem[]) => void;
}

export function PDFManager({
  usePdfKnowledge,
  onTogglePdfKnowledge,
  onFilesCountChange,
  onChunksChange,
}: PDFManagerProps) {
  const [uploading, setUploading] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [deletingTarget, setDeletingTarget] = useState<string | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string>("");
  const [uploadedFiles, setUploadedFiles] = useState<StoredPDF[]>([]);

  const onFilesCountRef = useRef(onFilesCountChange);
  onFilesCountRef.current = onFilesCountChange;
  const onChunksRef = useRef(onChunksChange);
  onChunksRef.current = onChunksChange;

  const getPinHeader = () => {
    const storedPin = typeof window !== "undefined" ? localStorage.getItem("app_pin_auth") || "" : "";
    return { "x-app-pin": storedPin };
  };

  const fetchStoredFiles = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await fetch("/api/pdf", {
        method: "GET",
        headers: getPinHeader(),
        cache: "no-store",
      });
      if (res.ok) {
        const data = await res.json();
        const files: StoredPDF[] = data.files || [];
        const chunks: PDFChunkItem[] = data.chunks || [];
        setUploadedFiles(files);
        onFilesCountRef.current?.(files.length);
        onChunksRef.current?.(chunks);
      }
    } catch (error) {
      console.error("Error fetching PDFs:", error);
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    fetchStoredFiles();
  }, [fetchStoredFiles]);

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setUploadStatus("❌ Please select a PDF file");
      return;
    }

    setUploading(true);
    setUploadStatus("📄 Uploading & indexing PDF...");

    try {
      const formData = new FormData();
      formData.append("file", file);

      const response = await fetch("/api/pdf", {
        method: "POST",
        headers: getPinHeader(),
        body: formData,
      });

      const result = await response.json();

      if (response.ok) {
        setUploadStatus(`✅ ${result.filename} uploaded!`);
        onTogglePdfKnowledge(true);
        await fetchStoredFiles();
        setTimeout(() => setUploadStatus(""), 3000);
      } else {
        setUploadStatus(`❌ Upload failed: ${result.error}`);
      }
    } catch (error) {
      setUploadStatus("❌ Upload failed: Network error");
      console.error("Upload error:", error);
    } finally {
      setUploading(false);
      if (event.target) {
        event.target.value = "";
      }
    }
  };

  const handleDeleteFile = async (filename: string) => {
    setDeletingTarget(filename);
    try {
      const response = await fetch(`/api/pdf?filename=${encodeURIComponent(filename)}`, {
        method: "DELETE",
        headers: getPinHeader(),
      });

      const result = await response.json();

      if (response.ok) {
        const remaining: StoredPDF[] = result.files || uploadedFiles.filter((f) => f.filename !== filename);
        const remainingChunks: PDFChunkItem[] = result.chunks || [];
        setUploadedFiles(remaining);
        onFilesCountRef.current?.(remaining.length);
        onChunksRef.current?.(remainingChunks);
        setUploadStatus(`🗑️ ${filename} permanently deleted!`);
        setTimeout(() => setUploadStatus(""), 3000);
      } else {
        setUploadStatus(`❌ Delete failed: ${result.error}`);
      }
    } catch (error) {
      setUploadStatus("❌ Delete failed: Network error");
      console.error("Delete error:", error);
    } finally {
      setDeletingTarget(null);
    }
  };

  const handleDeleteAll = async () => {
    setDeletingTarget("__ALL__");
    try {
      const response = await fetch("/api/pdf?all=true", {
        method: "DELETE",
        headers: getPinHeader(),
      });

      const result = await response.json();

      if (response.ok) {
        setUploadedFiles([]);
        onFilesCountRef.current?.(0);
        onChunksRef.current?.([]);
        setUploadStatus("🧹 All PDFs deleted! AI will no longer use any PDF.");
        setTimeout(() => setUploadStatus(""), 3500);
      } else {
        setUploadStatus(`❌ Failed to clear PDFs: ${result.error}`);
      }
    } catch (error) {
      setUploadStatus("❌ Failed to clear PDFs: Network error");
    } finally {
      setDeletingTarget(null);
    }
  };

  return (
    <div className="border border-slate-200 rounded-lg p-3 bg-white space-y-3">
      {/* Header + Use PDF Toggle */}
      <div className="flex items-center justify-between gap-2 flex-wrap border-b border-slate-100 pb-2">
        <div>
          <Label className="text-xs font-semibold text-slate-800">📚 PDF / SOP Knowledge</Label>
          <p className="text-[11px] text-slate-500">
            {usePdfKnowledge
              ? "Active — AI references uploaded PDFs instantly"
              : "Paused — AI is ignoring all PDFs"}
          </p>
        </div>

        <div className="flex items-center gap-2 bg-slate-100 px-2.5 py-1 rounded-lg border border-slate-200">
          <span className="text-[11px] font-medium text-slate-700">Use PDFs</span>
          <Switch
            checked={usePdfKnowledge}
            onCheckedChange={onTogglePdfKnowledge}
            className="scale-75 data-[state=checked]:bg-emerald-600"
          />
        </div>
      </div>

      {/* Upload & Actions */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <input
            type="file"
            accept=".pdf"
            onChange={handleFileUpload}
            disabled={uploading}
            className="hidden"
            id="pdf-upload"
          />
          <Label
            htmlFor="pdf-upload"
            className={`cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
              uploading
                ? "bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed"
                : "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100"
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            {uploading ? "Uploading..." : "Upload PDF"}
          </Label>

          <button
            type="button"
            onClick={fetchStoredFiles}
            disabled={loadingList}
            className="inline-flex items-center gap-1 px-2 py-1.5 text-[11px] text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors"
            title="Refresh stored PDFs from Pinecone"
          >
            <RefreshCw className={`w-3 h-3 ${loadingList ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>

        {uploadedFiles.length > 0 && (
          <button
            type="button"
            onClick={handleDeleteAll}
            disabled={deletingTarget !== null}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-red-600 hover:text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg transition-colors disabled:opacity-50"
          >
            <Trash2 className="w-3 h-3" />
            {deletingTarget === "__ALL__" ? "Clearing..." : "Delete All"}
          </button>
        )}
      </div>

      {/* Status Message */}
      {uploadStatus && (
        <div className="text-[11px] p-2 rounded-md bg-slate-50 border border-slate-200 text-slate-700">
          {uploadStatus}
        </div>
      )}

      {/* Stored Files List */}
      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-slate-500">
          Stored in Database ({uploadedFiles.length}):
        </div>

        {loadingList ? (
          <div className="text-[11px] text-slate-400 py-2">Loading stored PDFs...</div>
        ) : uploadedFiles.length === 0 ? (
          <div className="text-[11px] text-slate-400 py-2 bg-slate-50 rounded-md px-2.5 border border-dashed border-slate-200">
            No PDFs stored. AI will answer directly from profile &amp; general knowledge.
          </div>
        ) : (
          <div className="space-y-1.5 max-h-[150px] overflow-y-auto pr-1">
            {uploadedFiles.map((file) => (
              <div
                key={file.filename}
                className="flex items-center justify-between gap-2 bg-slate-50 p-2 rounded-lg border border-slate-200 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <FileText className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span className="text-slate-800 font-medium truncate">{file.filename}</span>
                  <span className="text-[10px] text-slate-400 shrink-0">
                    ({file.chunkCount} {file.chunkCount === 1 ? "chunk" : "chunks"})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteFile(file.filename)}
                  disabled={deletingTarget !== null}
                  className="inline-flex items-center gap-1 text-[11px] text-red-600 hover:text-red-700 px-2 py-1 rounded border border-red-200 bg-white hover:bg-red-50 shrink-0 disabled:opacity-50"
                >
                  <Trash2 className="w-3 h-3" />
                  {deletingTarget === file.filename ? "Deleting..." : "Delete"}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
