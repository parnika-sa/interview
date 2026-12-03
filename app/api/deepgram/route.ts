import { createClient } from "@deepgram/sdk";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const clientPin = request.headers.get("x-app-pin");
  const requiredPin = process.env.APP_PIN || "1234";
  if (requiredPin && clientPin !== requiredPin) {
    return NextResponse.json(
      { error: "Unauthorized: Invalid PIN" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "DEEPGRAM_API_KEY is not configured on the server." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }

  // Try creating a short-lived project key if the account key has manage scope;
  // otherwise securely fall back to the PIN-gated server key.
  try {
    const deepgram = createClient(apiKey);
    const { result: projectsResult, error: projectsError } =
      await deepgram.manage.getProjects();

    if (!projectsError && projectsResult?.projects?.[0]) {
      const project = projectsResult.projects[0];
      const { result: newKeyResult, error: newKeyError } =
        await deepgram.manage.createProjectKey(project.project_id, {
          comment: "ephemeral-interview-session",
          scopes: ["usage:write"],
          tags: ["next.js"],
          time_to_live_in_seconds: 30,
        });

      if (!newKeyError && newKeyResult?.key) {
        return NextResponse.json(
          { key: newKeyResult.key, temporary: true },
          { headers: { "Cache-Control": "no-store" } }
        );
      }
    }
  } catch (err) {
    console.warn("Deepgram ephemeral key creation skipped, using fallback key:", err);
  }

  return NextResponse.json(
    { key: apiKey, temporary: false },
    { headers: { "Cache-Control": "no-store" } }
  );
}
