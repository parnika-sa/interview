import { NextRequest, NextResponse } from "next/server";
import { pineconeService } from "../../../lib/agents/pineconeService";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

function isAuthorized(request: NextRequest): boolean {
  const clientPin = request.headers.get("x-app-pin");
  const requiredPin = process.env.APP_PIN || "1234";
  return !requiredPin || clientPin === requiredPin;
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized: Invalid PIN" }, { status: 401 });
  }

  try {
    const { files, chunks } = await pineconeService.listDocumentsWithChunks();
    return NextResponse.json({ files, chunks });
  } catch (error) {
    console.error("PDF list error:", error);
    return NextResponse.json({ error: "Failed to list PDFs" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized: Invalid PIN" }, { status: 401 });
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file") as File;

    if (!file) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }

    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      return NextResponse.json({ error: "Only PDF files are allowed" }, { status: 400 });
    }

    const uploadedDoc = await pineconeService.uploadPDF(file);

    if (uploadedDoc) {
      return NextResponse.json({
        message: "PDF uploaded successfully",
        filename: uploadedDoc.metadata.filename,
        chunkCount: uploadedDoc.chunks.length,
        pageCount: uploadedDoc.metadata.pageCount,
        size: file.size,
      });
    } else {
      return NextResponse.json(
        { error: "Failed to extract readable text or upload PDF (scanned image PDFs are not supported)." },
        { status: 500 }
      );
    }
  } catch (error) {
    console.error("PDF upload error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized: Invalid PIN" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const deleteAll = searchParams.get("all") === "true";
    const filename = searchParams.get("filename");

    if (deleteAll) {
      const success = await pineconeService.deleteAllDocuments();
      if (success) {
        return NextResponse.json({ message: "All PDFs deleted successfully", files: [], chunks: [] });
      }
      return NextResponse.json({ error: "Failed to delete all PDFs" }, { status: 500 });
    }

    if (!filename) {
      return NextResponse.json({ error: "No filename provided" }, { status: 400 });
    }

    const success = await pineconeService.deleteDocument(filename);

    if (success) {
      const data = await pineconeService.listDocumentsWithChunks();
      return NextResponse.json({
        message: "PDF deleted successfully",
        files: data.files.filter((f) => f.filename !== filename),
        chunks: data.chunks.filter((c) => c.filename !== filename),
      });
    } else {
      return NextResponse.json({ error: "Failed to delete PDF" }, { status: 500 });
    }
  } catch (error) {
    console.error("PDF delete error:", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
