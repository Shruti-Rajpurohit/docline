import { NextResponse } from "next/server";
import { clearSessionCookieHeader } from "@/lib/identity";

export async function POST() {
  return NextResponse.json(
    { ok: true },
    { headers: { "set-cookie": clearSessionCookieHeader() } }
  );
}
