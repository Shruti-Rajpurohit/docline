import { count, eq } from "drizzle-orm";
import { ArrowUpRight, Check } from "lucide-react";
import { db } from "@/db";
import { organizations, products } from "@/db/schema";
import { resolvePageActor } from "@/lib/identity";
import { PageHeader } from "@/components/page-header";
import { PLANS, refreshMonthlyCredits, type PlanId } from "@/lib/plans";

export const dynamic = "force-dynamic";

const PLAN_DETAILS: { id: PlanId; description: string; bullets: string[] }[] = [
  {
    id: "free",
    description: "Explore Docline with a small workspace and monthly allowance.",
    bullets: ["5 runs per month", "Up to 1 product", "Human-reviewed documentation patches"],
  },
  {
    id: "starter",
    description: "For growing product teams with regular releases.",
    bullets: ["100 runs per month", "Up to 10 products", "Slack notifications and GitHub webhooks"],
  },
  {
    id: "enterprise",
    description: "For larger organizations with advanced security and deployment needs.",
    bullets: ["500 runs per month", "Unlimited products", "SSO, BYO Ollama, VPC, or self-hosting"],
  },
];

export default async function BillingPage() {
  const actor = await resolvePageActor();
  if (!actor) return null;
  const quota = await refreshMonthlyCredits(actor.organizationId);
  const [organization] = await db.select({
    name: organizations.name,
  }).from(organizations).where(eq(organizations.id, actor.organizationId));
  const [productCount] = await db.select({ value: count() }).from(products)
    .where(eq(products.organizationId, actor.organizationId));
  const contactEmail = process.env.NEXT_PUBLIC_CONTACT_EMAIL || "founder@docline.app";
  const remaining = quota?.runCredits === -1 ? "Unlimited" : String(quota?.runCredits ?? 0);
  const activePlan = quota?.plan ?? PLANS.free;
  const usedProducts = Number(productCount?.value ?? 0);

  return (
    <div>
      <PageHeader kicker="workspace billing" title="Plans & Credits" sub="Understand your run allowance and choose the right Docline plan for your release cadence." />
      <section className="card mb-6 p-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div><p className="kicker">Workspace</p><p className="mt-1 text-[15px] font-semibold text-snow">{organization?.name ?? "Workspace"}</p></div>
          <div><p className="kicker">Current plan</p><p className="mt-1 text-[15px] font-semibold text-snow">{activePlan.name}</p></div>
          <div>
            <p className="kicker">Monthly runs remaining</p>
            <p className="mt-1 text-[15px] font-semibold text-mint">{remaining} / {activePlan.monthlyRuns}</p>
            <p className="mt-1 text-[10px] text-fog">Resets {quota?.creditsResetAt.toLocaleDateString() ?? "next month"}</p>
          </div>
          <div><p className="kicker">Products used</p><p className="mt-1 text-[15px] font-semibold text-snow">
            {usedProducts} / {activePlan.maxProducts === null ? "Unlimited" : activePlan.maxProducts}
          </p></div>
        </div>
      </section>
      <div className="grid gap-4 lg:grid-cols-3">
        {PLAN_DETAILS.map((details) => {
          const plan = PLANS[details.id];
          const isActive = plan.id === activePlan.id;
          const subject = `Docline ${plan.name} plan request`;
          const body = `Hello Docline,\n\nI would like to discuss the ${plan.name} plan for workspace "${organization?.name ?? "Workspace"}".\n\nThank you.`;
          return (
          <article key={plan.id} className={`card flex flex-col p-5 ${isActive ? "border-mint/50 ring-1 ring-mint/20" : ""}`}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[16px] font-semibold text-snow">{plan.name}</h2>
              {isActive && <span className="rounded-full bg-mint-dim px-2 py-1 text-[9px] font-semibold uppercase tracking-wide text-mint">Current plan</span>}
            </div>
            <p className="mt-2 min-h-12 text-[12px] leading-relaxed text-fog">{details.description}</p>
            <p className="mt-3 font-mono text-[11px] text-mint">{plan.monthlyRuns} runs / month · {plan.maxProducts === null ? "Unlimited products" : `${plan.maxProducts} products`}</p>
            <ul className="mt-4 flex-1 space-y-3">
              {details.bullets.map((bullet) => <li key={bullet} className="flex gap-2 text-[12px] text-snow/80"><Check size={14} className="mt-0.5 shrink-0 text-mint" />{bullet}</li>)}
            </ul>
            <a href={`mailto:${contactEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`} className="mt-5 inline-flex items-center justify-center gap-2 rounded-lg border border-hairline px-3 py-2 text-[11px] font-medium text-snow hover:border-mint/50">
              {isActive ? "Contact us about this plan" : `Request ${plan.name}`} <ArrowUpRight size={13} />
            </a>
          </article>
          );
        })}
      </div>
      <section className="mt-6 flex flex-col items-start justify-between gap-4 rounded-2xl border border-mint/30 bg-mint-dim p-5 sm:flex-row sm:items-center">
        <div>
          <h2 className="text-[16px] font-semibold text-snow">Need a custom plan?</h2>
          <p className="mt-1 text-[12px] text-fog">Talk directly with the Docline team about pricing, deployment, and rollout.</p>
        </div>
        <a href={`mailto:${contactEmail}?subject=${encodeURIComponent("Docline custom plan")}`} className="btn-primary shrink-0">
          Talk to Founder / Request Custom Plan <ArrowUpRight size={14} />
        </a>
      </section>
    </div>
  );
}
