import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { hashPassword, resolveRequestActor } from "@/lib/identity";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const actor = await resolveRequestActor(req);
  if (!actor) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  if (actor.role !== "APPROVER") return NextResponse.json({ error: "Only Approvers can add workspace members." }, { status: 403 });
  let body: Record<string, unknown>;
  try {
    body = await req.json() as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.temporaryPassword === "string" ? body.temporaryPassword : "";
  const role = body.role;
  if (!name || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
    return NextResponse.json({ error: "Enter a valid name and email address." }, { status: 400 });
  }
  if (password.length < 8 || password.length > 256) {
    return NextResponse.json({ error: "Temporary password must be 8–256 characters." }, { status: 400 });
  }
  if (role !== "WRITER" && role !== "REVIEWER" && role !== "APPROVER") {
    return NextResponse.json({ error: "Role must be WRITER, REVIEWER, or APPROVER." }, { status: 400 });
  }
  try {
    const [member] = await db.insert(users).values({
      id: randomUUID(),
      organizationId: actor.organizationId,
      name,
      email,
      role,
      passwordHash: hashPassword(password),
    }).returning({ id: users.id, name: users.name, email: users.email, role: users.role });
    return NextResponse.json({ member }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "23505") {
      return NextResponse.json({ error: "An account with that email already exists." }, { status: 409 });
    }
    throw error;
  }
}
