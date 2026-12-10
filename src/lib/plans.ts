import { eq } from "drizzle-orm";
import { db } from "@/db";
import { organizations } from "@/db/schema";

export const PLANS = {
  free: { id: "free", name: "Free", monthlyRuns: 5, maxProducts: 1 },
  starter: { id: "starter", name: "Starter", monthlyRuns: 100, maxProducts: 10 },
  enterprise: { id: "enterprise", name: "Enterprise", monthlyRuns: 500, maxProducts: null },
} as const;

export type PlanId = keyof typeof PLANS;

export function getPlanConfig(plan: string) {
  if (plan === "starter" || plan === "starter_pack") return PLANS.starter;
  if (plan === "enterprise" || plan === "growth") return PLANS.enterprise;
  return PLANS.free;
}

export function nextCreditsReset(from: Date): Date {
  const next = new Date(from);
  const day = next.getUTCDate();
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(day, lastDay));
  return next;
}

export async function refreshMonthlyCredits(
  organizationId: string,
  now = new Date()
): Promise<{
  plan: (typeof PLANS)[PlanId];
  runCredits: number;
  creditsResetAt: Date;
} | null> {
  return db.transaction(async (tx) => {
    const [organization] = await tx.select({
      plan: organizations.plan,
      runCredits: organizations.runCredits,
      creditsResetAt: organizations.creditsResetAt,
    }).from(organizations)
      .where(eq(organizations.id, organizationId))
      .for("update");
    if (!organization) return null;

    const plan = getPlanConfig(organization.plan);
    let creditsResetAt = organization.creditsResetAt;
    let runCredits = organization.runCredits;
    if (!creditsResetAt || creditsResetAt <= now) {
      creditsResetAt = creditsResetAt ?? now;
      do {
        creditsResetAt = nextCreditsReset(creditsResetAt);
      } while (creditsResetAt <= now);
      runCredits = plan.monthlyRuns;
      await tx.update(organizations).set({ runCredits, creditsResetAt })
        .where(eq(organizations.id, organizationId));
    }

    return { plan, runCredits, creditsResetAt };
  });
}
