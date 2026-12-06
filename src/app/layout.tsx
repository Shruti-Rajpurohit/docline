import type { Metadata } from "next";
import type { ReactNode } from "react";
import { count, eq } from "drizzle-orm";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { ensureWorkspaceBootstrap } from "@/lib/seed";
import { resolvePageActor } from "@/lib/identity";
import { Shell } from "@/components/shell";
import { AuthWall } from "@/components/auth-wall";
import "./globals.css";
import { and } from "drizzle-orm";

export const metadata: Metadata = {
  title: "Docline — Documentation that ships itself, with your sign-off",
  description:
    "Docline watches product releases, drafts documentation updates in your house voice, and ships them only after human approval.",
};

export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: ReactNode }) {
  await ensureWorkspaceBootstrap();
  const actor = await resolvePageActor();
  const [pending] = actor ? await db
    .select({ n: count() })
    .from(sessions)
    .where(and(eq(sessions.organizationId, actor.organizationId), eq(sessions.status, "AWAITING_REVIEW")))
    : [{ n: 0 }];

  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <body className="antialiased">
        <Shell pendingCount={pending?.n ?? 0} authenticated={Boolean(actor)} authFallback={<AuthWall />}>
          {children}
        </Shell>
      </body>
    </html>
  );
}
