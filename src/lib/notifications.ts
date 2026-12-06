interface RunCompleteNotification {
  toEmail?: string | null;
  productName: string;
  title: string;
  status: string;
  sessionUrl: string;
  notificationEmail?: string;
  slackWebhookUrl?: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char] ?? char);
}

function parseSender(from: string): { name: string; email: string } {
  const match = from.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  if (match) {
    return { name: match[1].trim() || "Docline", email: match[2].trim() };
  }
  return { name: "Docline", email: from.trim() };
}

async function sendBrevoEmail(params: {
  to: string;
  subject: string;
  textContent: string;
  htmlContent: string;
}): Promise<void> {
  const apiKey = process.env.BREVO_API_KEY;
  const from = process.env.NOTIFICATION_FROM_EMAIL;
  if (!apiKey || !from) {
    throw new Error("Email sending requires BREVO_API_KEY and NOTIFICATION_FROM_EMAIL.");
  }
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": apiKey,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      sender: parseSender(from),
      to: [{ email: params.to }],
      subject: params.subject,
      textContent: params.textContent,
      htmlContent: params.htmlContent,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Brevo email delivery failed with status ${response.status}.`);
  }
}

export async function sendPasswordResetEmail(email: string, resetUrl: string): Promise<void> {
  const safeUrl = escapeHtml(resetUrl);
  await sendBrevoEmail({
    to: email,
    subject: "Reset your Docline password",
    textContent: `Use this link to reset your Docline password. It expires in 60 minutes:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
    htmlContent: `<p>Use the link below to reset your Docline password. It expires in 60 minutes.</p><p><a href="${safeUrl}">Reset your password</a></p><p>If you did not request this, you can ignore this email.</p>`,
  });
}

function isDeliverableEmail(value: string): boolean {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return false;
  return !/(^|\.)localhost$/i.test(value.split("@")[1]);
}

async function postJson(url: string, headers: HeadersInit, body: unknown): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Notification request failed with status ${response.status}.`);
}

export async function notifyRunComplete({
  toEmail,
  productName,
  title,
  status,
  sessionUrl,
  notificationEmail,
  slackWebhookUrl,
}: RunCompleteNotification): Promise<void> {
  const recipient = toEmail && isDeliverableEmail(toEmail)
    ? toEmail
    : notificationEmail && isDeliverableEmail(notificationEmail)
      ? notificationEmail
      : process.env.NOTIFICATION_EMAIL || "";
  const apiKey = process.env.BREVO_API_KEY;
  const from = process.env.NOTIFICATION_FROM_EMAIL;
  const errors: string[] = [];
  if (apiKey && isDeliverableEmail(recipient)) {
    try {
      if (!from) throw new Error("NOTIFICATION_FROM_EMAIL is required when BREVO_API_KEY is configured.");
      const safeProduct = escapeHtml(productName);
      const safeTitle = escapeHtml(title);
      const safeStatus = escapeHtml(status);
      const safeUrl = escapeHtml(sessionUrl);
      await sendBrevoEmail({
        to: recipient,
        subject: `Docline run ${status}: ${productName}`,
        textContent: `${productName}: ${title}\nStatus: ${status}\nReview: ${sessionUrl}`,
        htmlContent: `<p><strong>${safeProduct}</strong>: ${safeTitle}</p><p>Status: ${safeStatus}</p><p><a href="${safeUrl}">Review session</a></p>`,
      });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Email notification failed.");
    }
  }
  const slackUrl = slackWebhookUrl || process.env.SLACK_WEBHOOK_URL;
  if (slackUrl) {
    try {
      const parsedUrl = new URL(slackUrl);
      if (parsedUrl.protocol !== "https:") {
        throw new Error("SLACK_WEBHOOK_URL must use HTTPS.");
      }
      await postJson(slackUrl, { "content-type": "application/json" }, {
        text: `*${productName}* — ${title}\nStatus: *${status}* · <${sessionUrl}|Review session>`,
      });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Slack notification failed.");
    }
  }
  if (errors.length > 0) throw new Error(errors.join(" "));
}