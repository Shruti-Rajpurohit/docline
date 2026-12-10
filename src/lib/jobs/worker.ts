import { and, eq } from "drizzle-orm";
import { db, pool } from "@/db";
import { products, sessions, users } from "@/db/schema";
import type { Actor } from "@/lib/identity";
import { runPipeline, serverActorByRole } from "@/lib/actions";
import { notifyRunComplete } from "@/lib/notifications";
import { credentialsForOrganization } from "@/lib/org-settings";

type QueueRow = {
  id: string;
  organization_id: string;
  job_type: string;
  payload: Record<string, unknown>;
  attempts: number;
};

const MAX_ATTEMPTS = 5;
const POLL_INTERVAL_MS = 1_000;

let worker: Promise<void> | undefined;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function requiredString(payload: Record<string, unknown>, key: string): string {
  const value = payload[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid queued job field: ${key}`);
  }
  return value;
}

function reportJobProgress(jobId: string, organizationId: string): (stage: string) => Promise<void> {
  return async (stage) => {
    try {
      await pool.query(
        `UPDATE pipeline_jobs
         SET result = jsonb_build_object('stage', $2::text), updated_at = now()
         WHERE id = $1 AND status = 'RUNNING' AND organization_id = $3`,
        [jobId, stage, organizationId]
      );
    } catch (error) {
      console.error("[docline] pipeline job progress update failed", {
        jobId,
        errorType: error instanceof Error ? error.name : "unknown",
      });
    }
  };
}

async function claimJob(): Promise<QueueRow | null> {
  const result = await pool.query<QueueRow>(`
    WITH candidate AS (
      SELECT id
      FROM pipeline_jobs
      WHERE (status = 'QUEUED' AND available_at <= now())
         OR (status = 'RUNNING' AND locked_at < now() - interval '5 minutes')
      ORDER BY available_at, created_at
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    UPDATE pipeline_jobs AS job
    SET status = 'RUNNING',
        attempts = job.attempts + 1,
        locked_at = now(),
        updated_at = now()
    FROM candidate
    WHERE job.id = candidate.id
    RETURNING job.id, job.organization_id, job.job_type, job.payload, job.attempts
  `);
  return result.rows[0] ?? null;
}

async function executeJob(job: QueueRow): Promise<{ sessionId: string; status: string }> {
  if (job.job_type === "manual_run") {
    const payload = job.payload;
    const actorId = requiredString(payload, "actorId");
    const [actorRow] = await db
      .select({
        id: users.id,
        organizationId: users.organizationId,
        name: users.name,
        role: users.role,
        email: users.email,
      })
      .from(users)
      .where(and(eq(users.id, actorId), eq(users.organizationId, job.organization_id)));
    if (!actorRow) throw new Error("The run's user identity no longer exists.");
    const actor: Actor = actorRow;
    return runPipeline({
      productId: requiredString(payload, "productId"),
      baseRevision: requiredString(payload, "baseRevision"),
      headRevision: requiredString(payload, "headRevision"),
      changeSummary: typeof payload.changeSummary === "string" ? payload.changeSummary : "",
      provider: requiredString(payload, "provider"),
      model: requiredString(payload, "model"),
      diffText: requiredString(payload, "diffText"),
      triggerType: typeof payload.triggerType === "string" ? payload.triggerType : "MANUAL",
      actor,
      title: typeof payload.title === "string" ? payload.title : undefined,
      truncated: payload.truncated === true,
      auditMode: payload.auditMode === "deep" ? "deep" : "standard",
      onProgress: reportJobProgress(job.id, job.organization_id),
    }, { notifyOnCompletion: false });
  }
  if (job.job_type !== "github_push") {
    throw new Error(`Unsupported queued job type: ${job.job_type}`);
  }
  const payload = job.payload;
  const actor = await serverActorByRole("SYSTEM", job.organization_id);
  if (!actor) throw new Error("No system identity is provisioned for webhook runs");
  return runPipeline({
    productId: requiredString(payload, "productId"),
    baseRevision: requiredString(payload, "baseRevision"),
    headRevision: requiredString(payload, "headRevision"),
    changeSummary: typeof payload.changeSummary === "string" ? payload.changeSummary : "",
    provider: requiredString(payload, "provider"),
    model: requiredString(payload, "model"),
    diffText: requiredString(payload, "diffText"),
    triggerType: "WEBHOOK",
    actor,
    title: requiredString(payload, "title"),
    deliveryId: requiredString(payload, "deliveryId"),
    truncated: payload.truncated === true,
    onProgress: reportJobProgress(job.id, job.organization_id),
  }, { notifyOnCompletion: false });
}

async function sendCompletionNotification(
  job: QueueRow,
  result: { sessionId: string; status: string }
): Promise<void> {
  try {
    const [session] = await db
      .select({
        title: sessions.title,
        productName: products.name,
      })
      .from(sessions)
      .leftJoin(products, eq(sessions.productId, products.id))
      .where(and(
        eq(sessions.id, result.sessionId),
        eq(sessions.organizationId, job.organization_id)
      ));
    if (!session) throw new Error("Completed pipeline session was not found for notification.");
    const actorId = typeof job.payload.actorId === "string" ? job.payload.actorId : null;
    const [actor] = actorId
      ? await db.select({ email: users.email }).from(users).where(and(
          eq(users.id, actorId), eq(users.organizationId, job.organization_id)
        ))
      : [];
    const credentials = await credentialsForOrganization(job.organization_id);
    const baseUrl = (process.env.APP_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
    await notifyRunComplete({
      toEmail: actor?.email,
      productName: session.productName || "Docline",
      title: session.title,
      status: result.status,
      sessionUrl: `${baseUrl}/sessions/${encodeURIComponent(result.sessionId)}`,
      notificationEmail: credentials.notificationEmail,
      slackWebhookUrl: credentials.slackWebhookUrl,
    });
  } catch (error) {
    console.error("[docline] run completion notification failed", {
      jobId: job.id,
      error: error instanceof Error ? error.message : "unknown notification error",
    });
  }
}

async function runWorker(): Promise<void> {
  while (true) {
    let job: QueueRow | null;
    try {
      job = await claimJob();
    } catch (error) {
      console.error("[docline] pipeline queue claim failed", {
        errorType: error instanceof Error ? error.name : "unknown",
      });
      await sleep(5_000);
      continue;
    }
    if (!job) {
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    const heartbeat = setInterval(() => {
      void pool.query(
        `UPDATE pipeline_jobs
         SET locked_at = now(), updated_at = now()
         WHERE id = $1 AND status = 'RUNNING' AND organization_id = $2`,
        [job.id, job.organization_id]
      ).catch((error: unknown) => {
        console.error("[docline] pipeline job heartbeat failed", {
          jobId: job.id,
          errorType: error instanceof Error ? error.name : "unknown",
        });
      });
    }, 60_000);
    try {
      const result = await executeJob(job);
      await pool.query(
        `UPDATE pipeline_jobs
         SET status = 'COMPLETED', result = $2::jsonb, locked_at = NULL,
             last_error = NULL, updated_at = now()
         WHERE id = $1 AND organization_id = $3`,
        [job.id, JSON.stringify(result), job.organization_id]
      );
      await sendCompletionNotification(job, result);
    } catch (error) {
      const errorType = error instanceof Error ? error.name : "unknown";
      const errorMessage = error instanceof Error ? error.message : "Unknown job execution error";
      const failed = job.attempts >= MAX_ATTEMPTS || errorMessage.includes("No run credits remaining");
      const delaySeconds = Math.min(300, 2 ** job.attempts * 5);
      await pool.query(
        `UPDATE pipeline_jobs
         SET status = $2,
             available_at = CASE WHEN $2 = 'QUEUED'
               THEN now() + ($3 * interval '1 second') ELSE available_at END,
             locked_at = NULL, last_error = $4, updated_at = now()
         WHERE id = $1 AND organization_id = $5`,
        [job.id, failed ? "FAILED" : "QUEUED", delaySeconds, errorMessage.slice(0, 1000), job.organization_id]
      );
      console.error("[docline] pipeline job failed", {
        jobId: job.id,
        attempt: job.attempts,
        willRetry: !failed,
        errorType,
      });
    } finally {
      clearInterval(heartbeat);
    }
  }
}

export function startPipelineJobWorker(): void {
  worker ??= runWorker();
  void worker.catch((error) => {
    console.error("[docline] pipeline worker stopped", {
      errorType: error instanceof Error ? error.name : "unknown",
    });
  });
}
