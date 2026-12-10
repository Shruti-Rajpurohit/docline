import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { organizations, users } from "@/db/schema";
import { refreshMonthlyCredits } from "@/lib/plans";
import {
  clearSessionCookieHeader,
  isSsoMode,
  resolveRequestActor,
  sessionCookieHeader,
} from "@/lib/identity";

export const dynamic = "force-dynamic";

/** GET: who am I? In demo mode also lists the workspace users you can assume. */
export async function GET(req: Request) {
  const actor = await resolveRequestActor(req);
  let workspace: {
    name: string;
    plan: string;
    planName: string;
    runCredits: number;
    monthlyRuns: number;
    creditsResetAt: string;
  } | null = null;
  if (actor) {
    const credits = await refreshMonthlyCredits(actor.organizationId);
    const [organization] = await db.select({ name: organizations.name })
      .from(organizations).where(eq(organizations.id, actor.organizationId));
    if (credits && organization) {
      workspace = {
        name: organization.name,
        plan: credits.plan.id,
        planName: credits.plan.name,
        runCredits: credits.runCredits,
        monthlyRuns: credits.plan.monthlyRuns,
        creditsResetAt: credits.creditsResetAt.toISOString(),
      };
    }
  }
  let demoUsers: { id: string; name: string; role: string; email: string }[] | undefined;
  const demoAllowed =
    !isSsoMode() &&
    (process.env.NODE_ENV !== "production" || process.env.DOCLINE_DEMO_MODE === "1");
  if (demoAllowed) {
    const query = db
      .select({ id: users.id, name: users.name, role: users.role, email: users.email })
      .from(users)
      .orderBy(asc(users.name));
    demoUsers = await (actor
      ? query.where(eq(users.organizationId, actor.organizationId))
      : query.where(eq(users.organizationId, "org-default")));
  }
  return NextResponse.json({
    actor,
    workspace,
    mode: isSsoMode() ? "sso" : "demo",
    demoUsers,
    demoAllowed,
  });
}

/** POST { userId }: sign in as an existing workspace user (demo mode only).
 *  The role is read from the users table — the request cannot pick one. */
export async function POST(req: Request) {
  if (isSsoMode()) {
    return NextResponse.json(
      { error: "Identity is managed by your SSO proxy in sso mode." },
      { status: 403 }
    );
  }
  if (process.env.NODE_ENV === "production" && process.env.DOCLINE_DEMO_MODE !== "1") {
    return NextResponse.json(
      { error: "The demo identity picker is disabled. Configure DOCLINE_AUTH_MODE=sso, or set DOCLINE_DEMO_MODE=1 only for evaluation deployments." },
      { status: 403 }
    );
  }
  let userId = "";
  try {
    const body = (await req.json()) as { userId?: unknown };
    if (typeof body.userId === "string") userId = body.userId;
  } catch {
    /* fall through */
  }
  const actor = await resolveRequestActor(req);
  const rows = await db
    .select({ id: users.id, name: users.name, role: users.role, email: users.email })
    .from(users)
    .where(eq(users.organizationId, actor?.organizationId ?? "org-default"));
  const user = rows.find((u) => u.id === userId);
  if (!user) {
    return NextResponse.json({ error: "Unknown user." }, { status: 401 });
  }
  return NextResponse.json(
    { actor: user },
    { headers: { "set-cookie": sessionCookieHeader(user.id) } }
  );
}

export async function DELETE() {
  return NextResponse.json(
    { ok: true },
    { headers: { "set-cookie": clearSessionCookieHeader() } }
  );
}
