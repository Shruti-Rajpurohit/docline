import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { isSsoMode } from "@/lib/identity";
import { sendPasswordResetEmail } from "@/lib/notifications";

export const dynamic = "force-dynamic";
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const GENERIC_RESPONSE = {
  message: "If an account exists for that email, a password reset link will be sent shortly.",
};

function resetBaseUrl(): URL {
  const configured = process.env.APP_BASE_URL || "http://localhost:3000";
  const url = new URL(configured);
  if (process.env.NODE_ENV === "production" && url.protocol !== "https:") {
    throw new Error("APP_BASE_URL must use HTTPS in production for password reset links.");
  }
  return new URL("/reset-password", url);
}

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
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }
  let resetUrl: URL;
  try {
    if (!process.env.RESEND_API_KEY || !process.env.NOTIFICATION_FROM_EMAIL) {
      return NextResponse.json(
        { error: "Password reset email is not configured. Contact your Docline administrator." },
        { status: 503 }
      );
    }
    resetUrl = resetBaseUrl();
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Password reset email is not configured." },
      { status: 503 }
    );
  }

  const [user] = await db.select({ id: users.id, email: users.email })
    .from(users).where(eq(users.email, email));
  if (user) {
    const token = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);
    await db.update(users).set({
      passwordResetTokenHash: tokenHash,
      passwordResetExpiresAt: expiresAt,
    }).where(eq(users.id, user.id));

    resetUrl.searchParams.set("token", token);
    try {
      await sendPasswordResetEmail(user.email, resetUrl.toString());
    } catch (error) {
      await db.update(users).set({
        passwordResetTokenHash: null,
        passwordResetExpiresAt: null,
      }).where(and(
        eq(users.id, user.id),
        eq(users.passwordResetTokenHash, tokenHash)
      ));
      console.error("[docline] password reset email delivery failed", {
        userId: user.id,
        error: error instanceof Error ? error.message : "unknown email error",
      });
    }
  }
  return NextResponse.json(GENERIC_RESPONSE);
}
