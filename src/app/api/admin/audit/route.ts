import { NextResponse } from "next/server";

export function GET() {
  return NextResponse.json(
    { error: "The audit trail is part of the System Administrator home." },
    { status: 410 }
  );
}
