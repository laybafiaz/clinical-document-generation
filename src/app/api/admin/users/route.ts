import { NextResponse } from "next/server";

export function GET() {
  return NextResponse.json(
    { error: "User administration is not available through this route." },
    { status: 410 }
  );
}

export function POST() {
  return GET();
}
