import { PageHeader } from "@/components/page-header";
import { HelpGuide } from "@/components/help-guide";
import { resolvePageActor } from "@/lib/identity";
import { ShowSetupGuideButton } from "@/components/onboarding-checklist";

export const dynamic = "force-dynamic";

export default async function HelpPage() {
  const actor = await resolvePageActor();
  if (!actor) return null;
  return (
    <div>
      <PageHeader
        kicker="documentation"
        title="Help & Guide"
        sub="A practical guide to connecting a product, running the pipeline, and publishing reviewed documentation."
        actions={<ShowSetupGuideButton organizationId={actor.organizationId} />}
      />
      <HelpGuide />
    </div>
  );
}
