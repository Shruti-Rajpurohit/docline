import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { organizations, users } from "@/db/schema";
import { hashPassword, isSsoMode, sessionCookieHeader } from "@/lib/identity";
import { nextCreditsReset } from "@/lib/plans";

export const dynamic = "force-dynamic";

function slugify(value: string): string {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
}

export async function POST(req: Request) {
  if (isSsoMode()) {
    return NextResponse.json({ error: "Workspace signup is disabled while SSO is enabled." }, { status: 403 });
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json() as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const workspaceName = typeof body.workspaceName === "string" ? body.workspaceName.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!name || name.length > 120 || !workspaceName || workspaceName.length > 120) {
    return NextResponse.json({ error: "Enter your name and a workspace name (up to 120 characters)." }, { status: 400 });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }
  if (password.length < 8 || password.length > 256) {
    return NextResponse.json({ error: "Password must be 8–256 characters." }, { status: 400 });
  }
  const organizationId = randomUUID();
  const userId = randomUUID();
  const systemUserId = randomUUID();
  const baseSlug = slugify(workspaceName) || "workspace";
  const organizationSlug = `${baseSlug}-${randomBytes(3).toString("hex")}`;
  try {
    await db.transaction(async (tx) => {
      await tx.insert(organizations).values({
        id: organizationId,
        name: workspaceName,
        slug: organizationSlug,
        plan: "free",
        runCredits: 5,
        runsUsed: 0,
        creditsResetAt: nextCreditsReset(new Date()),
      });
      await tx.insert(users).values({
        id: userId,
        organizationId,
        name,
        email,
        role: "APPROVER",
        passwordHash: hashPassword(password),
      });
      await tx.insert(users).values({
        id: systemUserId,
        organizationId,
        name: "Docline Pipeline",
        email: `pipeline+${systemUserId}@localhost`,
        role: "SYSTEM",
      });
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "23505") {
      return NextResponse.json({ error: "An account with that email already exists." }, { status: 409 });
    }
    throw error;
  }
  return NextResponse.json(
    { ok: true, organizationId },
    { status: 201, headers: { "set-cookie": sessionCookieHeader(userId) } }
  );
}
