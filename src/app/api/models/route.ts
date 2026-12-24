import { NextResponse } from "next/server";
import { FAMOUS_CHAT_MODELS } from "@/lib/chat-models";

export const runtime = "nodejs";

// The chat model picker's list: the Gemini and Claude allow-lists from
// `@/shared/api/models`, with no Vertex/gcloud round trip. `live` stays true
// since this is no longer a best-effort call that can fall back.
export async function GET() {
  return NextResponse.json({ models: FAMOUS_CHAT_MODELS, live: true });
}
