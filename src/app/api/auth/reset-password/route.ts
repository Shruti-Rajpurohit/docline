import { createHash } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { hashPassword, isSsoMode } from "@/lib/identity";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (isSsoMode()) {
    return NextResponse.json({ error: "Password reset is disabled while SSO is enabled." }, { status: 403 });
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json() as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const token = typeof body.token === "string" ? body.token : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    return NextResponse.json({ error: "This password reset link is invalid or expired. Request a new one." }, { status: 400 });
  }
  if (password.length < 8 || password.length > 256) {
    return NextResponse.json({ error: "Password must be 8–256 characters." }, { status: 400 });
  }
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const [updated] = await db.update(users).set({
    passwordHash: hashPassword(password),
    passwordResetTokenHash: null,
    passwordResetExpiresAt: null,
  }).where(and(
    eq(users.passwordResetTokenHash, tokenHash),
    gt(users.passwordResetExpiresAt, new Date())
  )).returning({ id: users.id });
  if (!updated) {
    return NextResponse.json({ error: "This password reset link is invalid or expired. Request a new one." }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
