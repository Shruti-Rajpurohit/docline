import { db } from "@/db";
import { documents, products, toneProfiles } from "@/db/schema";
import { ensureWorkspaceBootstrap } from "@/lib/seed";
import { PageHeader } from "@/components/page-header";
import { DocsBrowser } from "@/components/docs-browser";
import { and, asc, eq, inArray } from "drizzle-orm";
import { resolvePageActor } from "@/lib/identity";

export const dynamic = "force-dynamic";

export default async function DocsPage() {
  const actor = await resolvePageActor();
  if (!actor) return null;
  await ensureWorkspaceBootstrap();
  const productRows = await db.select().from(products).where(eq(products.organizationId, actor.organizationId));
  const [docRows, toneRows] = await Promise.all([
    db.select({
      id: documents.id,
      productId: documents.productId,
      path: documents.path,
      title: documents.title,
      docKind: documents.docKind,
      version: documents.version,
      updatedAt: documents.updatedAt,
    }).from(documents)
      .where(eq(documents.organizationId, actor.organizationId))
      .orderBy(asc(documents.path)),
    productRows.length
      ? db.select().from(toneProfiles).where(inArray(toneProfiles.productId, productRows.map((p) => p.id)))
      : Promise.resolve([]),
  ]);
  const defaultDocument = docRows.find((document) => document.productId === productRows[0]?.id);
  const [defaultContent] = defaultDocument
    ? await db.select({ id: documents.id, content: documents.content }).from(documents)
        .where(and(
          eq(documents.id, defaultDocument.id),
          eq(documents.organizationId, actor.organizationId)
        ))
    : [];

  return (
    <div>
      <PageHeader
        kicker="corpus · house voice"
        title="Documentation corpus"
        sub="The source of truth the pipeline reads — and the tree it writes to after approval. Every publish bumps the document version, so stale proposals are blocked instead of overwritten."
      />
      <DocsBrowser
        products={productRows.map((p) => ({ id: p.id, name: p.name, tagline: p.tagline }))}
        docs={docRows
          .sort((a, b) => a.path.localeCompare(b.path))
          .map((d) => ({
            id: d.id,
            productId: d.productId,
            path: d.path,
            title: d.title,
            docKind: d.docKind,
            content: d.id === defaultContent?.id ? defaultContent.content : null,
            version: d.version,
            updatedAt: d.updatedAt.toISOString(),
          }))}
        tones={toneRows.map((t) => ({
          productId: t.productId,
          voice: t.voice,
          person: t.person,
          formality: t.formality,
          rules: t.rules,
          samples: t.samples,
        }))}
      />
    </div>
  );
}
