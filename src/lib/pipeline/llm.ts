import {
  buildProposal,
  extractSignals,
  isOpenApiSpecPath,
  NOISE_PATH,
  parseDiff,
  validateProposal,
  type DocSection,
  type Proposal,
  type Signal,
  type ToneProfileLite,
} from "./engine";

interface DocLike {
  id: string;
  path: string;
  title: string;
  content: string;
  version: number;
  docKind?: string;
}

export interface LLMProviderResult {
  proposal: Proposal | null;
  reason: string | null;
}

export type ProgressCallback = (stage: string) => Promise<void> | void;

interface LLMInput {
  model: string;
  productName: string;
  changeSummary: string;
  diffText: string;
  tone: ToneProfileLite;
  docs: DocLike[];
  sections: DocSection[];
  signals: Signal[];
  thoroughAudit?: boolean;
  openrouterApiKey?: string;
  ollamaUrl?: string;
}

interface ParsedEdit {
  action?: "replace" | "append" | "create";
  docPath: string;
  sectionHeading: string;
  content: string;
  evidence?: string[];
}

interface ParsedResponse {
  impactStatement?: string;
  uncertainties?: string[];
  testsToRun?: string[];
  edits?: ParsedEdit[];
}

type DocKind = "api" | "developer" | "user" | "blog" | "other";

interface ImpactReport {
  decision: "update_required" | "no_update" | "human_investigation";
  technical_summary: string;
  user_impact: string;
  documentation_gaps: string[];
  affected_kinds: DocKind[];
  affected_docs?: string[];
}

const DOC_KINDS: DocKind[] = ["api", "developer", "user", "blog", "other"];
const MAX_ANALYSIS_DIFF_CHARS = Number(process.env.LLM_MAX_DIFF_CHARS || 15_000);
const MAX_DOCUMENTS = 20;
const MAX_DOCUMENT_CHARS = Number(process.env.LLM_MAX_DOC_CHARS || 8_000);
const REQUEST_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 300_000);

function rejected(provider: "openrouter" | "ollama", reason: string): LLMProviderResult {
  console.warn("[docline] LLM proposal failed/rejected:", `${provider}: ${reason}`);
  return { proposal: null, reason };
}

function canParseJson(text: string): boolean {
  try { JSON.parse(text); return true; } catch { return false; }
}

/** First balanced top-level {...} object, string-aware. Null if never closed. */
function firstBalancedObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/**
 * Extract the JSON object from a model reply.
 * Order matters: a code fence INSIDE a JSON string value (every guide with a bash/YAML
 * block has one) must never be mistaken for a wrapper around the whole reply.
 */
function stripJsonFence(raw: string): string {
  const text = raw.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "").trim();
  if (canParseJson(text)) return text;
  // Whole reply wrapped in ONE outer fence (anchored at both ends).
  const outer = /^```[A-Za-z]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(text);
  const unwrapped = outer ? outer[1].trim() : text;
  if (canParseJson(unwrapped)) return unwrapped;
  const balanced = firstBalancedObject(unwrapped);
  if (balanced) return balanced;
  // Truncated/unclosed output: best effort, parse error will surface a clear reason.
  const start = unwrapped.indexOf("{");
  const last = unwrapped.lastIndexOf("}");
  return start !== -1 && last > start ? unwrapped.slice(start, last + 1) : unwrapped;
}

/**
 * Fallback for models that emit almost-JSON: raw newlines/tabs inside string values and
 * un-doubled backslashes (shell line continuations, Windows paths, regexes in docs).
 * Only used after strict parsing has failed.
 */
function repairJsonStrings(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (ch === '"') { inString = false; out += ch; continue; }
    if (ch === "\n") { out += "\\n"; continue; }
    if (ch === "\r") { out += "\\r"; continue; }
    if (ch === "\t") { out += "\\t"; continue; }
    if (ch === "\\") {
      const next = text[i + 1];
      const validUnicode = next === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6));
      if (next !== undefined && ('"\\/bfnrt'.includes(next) || validUnicode)) {
        out += ch + next;
        i++;
      } else {
        out += "\\\\"; // lone backslash: keep it literally
      }
      continue;
    }
    out += ch;
  }
  return out;
}

/** Strict parse first; lenient repair only as a fallback. Throws the ORIGINAL error if both fail. */
function parseModelJson(raw: string): unknown {
  const candidate = stripJsonFence(raw);
  try {
    return JSON.parse(candidate);
  } catch (strictError) {
    try {
      return JSON.parse(repairJsonStrings(candidate));
    } catch {
      throw strictError;
    }
  }
}

const escapeRegExp = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const LLM_SKIP_PATH =
  /\.(min\.(js|css)|map|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|eot|pdf|snap)$|(^|\/)(dist|build|\.next|coverage|vendor)\//i;

/**
 * Prepare the raw diff for the model: drop noise/binary files (lockfiles, tests, minified,
 * assets), cap each file so one huge file cannot eat the budget, then fill the budget file
 * by file instead of blindly slicing the first N characters.
 */
function diffFilePriority(path: string): number {
  if (/(^|\/)(server|index|main)\.[tj]sx?$|(^|\/)(api|routes|controllers|handlers|schema|models)\/|\.env|package\.json|dockerfile/i.test(path)) {
    return 0; // Backend, API routes, schemas, env/config always first
  }
  if (/\.(ts|tsx|js|jsx|py|go|rs|java|rb)$/i.test(path)) return 1; // Other app logic
  if (/\.html?$|readme\.md$/i.test(path)) return 2; // UI pages & README
  if (/\.(css|scss|less|sass)$/i.test(path)) return 4; // CSS last (rarely changes docs)
  return 3;
}

export function prepareDiffForLLM(diffText: string, maxChars: number, perFileChars = 3_000): string {
  const pathOf = (block: string) => /^diff --git a\/(.+?) b\//.exec(block)?.[1] ?? "";
  const kept: { path: string; text: string; priority: number }[] = [];
  const omitted: string[] = [];
  for (const block of diffText.split(/^(?=diff --git )/m)) {
    const path = pathOf(block);
    if (!path) continue;
    if (NOISE_PATH.test(path) || LLM_SKIP_PATH.test(path) || /^(Binary files|GIT binary patch)/m.test(block)) {
      omitted.push(path);
      continue;
    }
    const priority = diffFilePriority(path);
    const cap = priority === 0 ? 5_500 : perFileChars;
    kept.push({
      path,
      priority,
      text: block.length > cap ? `${block.slice(0, cap)}\n[... diff for this file truncated ...]\n` : block,
    });
  }
  kept.sort((a, b) => a.priority - b.priority);
  let out = "";
  for (const file of kept) {
    if (out.length + file.text.length > maxChars) {
      omitted.push(`${file.path} (over size budget)`);
      continue;
    }
    out += file.text;
  }
  return omitted.length ? `${out}\n# Not shown to you (noise or over budget): ${omitted.join(", ")}\n` : out;
}

/**
 * Weak models often return only the children of a replaced OpenAPI key, or children at the
 * wrong indentation. Re-attach the original key line and re-indent, deterministically.
 */
function normalizeOpenApiYamlReplace(content: string, heading: string, before: string): string {
  const text = content.replace(/^```[A-Za-z]*[ \t]*\r?\n/, "").replace(/\r?\n?```\s*$/, "");
  const lines = text.split("\n");
  const firstIdx = lines.findIndex((line) => line.trim() !== "");
  if (firstIdx < 0) return text;
  const key = heading.startsWith("paths:") ? heading.slice("paths:".length) : heading.replace(/:$/, "");
  const keyLine = before.split("\n")[0].replace(/\r$/, "");
  const keyIndent = /^[ ]*/.exec(keyLine)![0];
  const keyRe = new RegExp(`^${escapeRegExp(keyIndent)}["']?${escapeRegExp(key)}["']?:`);
  if (keyRe.test(lines[firstIdx])) return text; // already has its key line
  // Never nest what is really a different top-level OpenAPI section.
  if (keyIndent === "" && /^(openapi|info|servers|paths|components|tags|security|externalDocs):/.test(lines[firstIdx])) {
    return text;
  }
  const body = lines.slice(firstIdx).filter((line) => line.trim() !== "");
  const minIndent = Math.min(...body.map((line) => /^[ ]*/.exec(line)![0].length));
  const nested = before.split("\n").slice(1).find((line) => line.trim() !== "" && /^[ ]/.test(line));
  const unit = nested ? Math.max(1, /^[ ]*/.exec(nested)![0].length - keyIndent.length) : 2;
  const target = keyIndent.length + unit;
  const reindented = lines.slice(firstIdx).map((line) =>
    line.trim() === "" ? line : `${" ".repeat(target)}${line.slice(minIndent)}`
  );
  return [keyLine, ...reindented].join("\n");
}

function headingLine(section: DocSection, path = section.docPath): string {
  return formatHeadingLine(section.heading, section.level, path);
}

function formatHeadingLine(heading: string, level: number, path: string): string {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  if (extension === ".rst") {
    const marker = (["=", "-", "~", "^"] as const)[Math.max(0, Math.min(level - 1, 3))];
    return `${heading}\n${marker.repeat(Math.max(1, heading.length))}`;
  }
  const mark = extension === ".adoc" || extension === ".asciidoc"
    ? "="
    : "#";
  return `${mark.repeat(Math.max(1, Math.min(level, 4)))} ${heading}`;
}

function startsWithHeading(content: string, heading: string): boolean {
  return new RegExp(`^#{1,4}\\s+${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(?:\\r?\\n|$)`)
    .test(content);
}

function startsWithDocumentHeading(content: string, heading: string, path: string): boolean {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  const firstLine = content.split(/\r?\n/, 2);
  if (extension === ".rst") {
    const title = firstLine[0]?.trim();
    const underline = firstLine[1]?.trim();
    return title === heading && Boolean(underline && /^([=\-~^])\1+$/.test(underline) && underline.length >= heading.length);
  }
  if (extension === ".adoc" || extension === ".asciidoc") {
    const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^={1,4}\\s+${escaped}\\s*(?:\\r?\\n|$)`).test(content);
  }
  return startsWithHeading(content, heading);
}

function userGuideCodeLeak(content: string): boolean {
  return /\$\{[^}]+\}/.test(content) ||
    /\B\/api\/[a-z0-9/_-]+/i.test(content) ||
    /\b[A-Z]{2,}_[A-Z0-9_]{2,}\b/.test(content);
}

function documentKind(doc: DocLike, input: LLMInput): DocKind {
  const sectionKind = input.sections.find((section) => section.docPath === doc.path)?.docKind;
  if (sectionKind) return sectionKind;
  if (DOC_KINDS.includes(doc.docKind as DocKind)) return doc.docKind as DocKind;
  if (/(^|\/)(user|guide|tutorial)(\/|[-_.]|$)/i.test(doc.path)) return "user";
  if (/(^|\/)(api|reference|openapi|swagger)(\/|[-_.]|$)/i.test(doc.path)) return "api";
  if (/(^|\/)(developer|setup|sdk|contributing)(\/|[-_.]|$)/i.test(doc.path)) return "developer";
  if (/(^|\/)(blog|changelog|release|releases)(\/|[-_.]|$)/i.test(doc.path)) return "blog";
  return "other";
}

function appendJsonOpenApiSection(before: string, addition: string): string {
  const current = JSON.parse(`{${before}}`) as Record<string, unknown>;
  const key = Object.keys(current)[0];
  if (!key || !current[key] || typeof current[key] !== "object" || Array.isArray(current[key])) {
    throw new Error("JSON OpenAPI append requires an object-valued section.");
  }
  const incoming = addition.trim().startsWith("{")
    ? JSON.parse(addition) as Record<string, unknown>
    : JSON.parse(`{${addition}}`) as Record<string, unknown>;
  const value = current[key] as Record<string, unknown>;
  const serialized = JSON.stringify({ [key]: { ...value, ...incoming } }, null, 2);
  return serialized.slice(1, -1).trim();
}

function replaceYamlOpenApiSection(before: string, content: string): string {
  return content + (before.endsWith("\n") && !content.endsWith("\n") ? "\n" : "");
}

function appendYamlOpenApiSection(before: string, addition: string): string {
  const appended = `${before}${before.endsWith("\n") ? "" : "\n"}${addition}`;
  return before.endsWith("\n") && !appended.endsWith("\n") ? `${appended}\n` : appended;
}

function buildEdit(
  input: LLMInput,
  edit: ParsedEdit
): { edit: Proposal["edits"][number] } | { error: string } {
  if (
    !edit ||
    typeof edit.docPath !== "string" ||
    typeof edit.sectionHeading !== "string" ||
    typeof edit.content !== "string" ||
    !edit.content.trim() ||
    (edit.evidence !== undefined &&
      (!Array.isArray(edit.evidence) || edit.evidence.some((ref) => typeof ref !== "string")))
  ) {
    return { error: "invalid_proposal_shape: malformed edit" };
  }
  const doc = input.docs.find((item) => item.path === edit.docPath);
  if (!doc) return { error: `unknown_document: ${edit.docPath}` };
  const docKind = documentKind(doc, input);
  if (docKind === "user" && userGuideCodeLeak(edit.content)) {
    return {
      error:
        'user_guide_code_leak: rewrite in plain end-user English without JS variables, template literals (${...}), or /api/ routes',
    };
  }
  const action = edit.action ?? "append";
  if (action !== "replace" && action !== "append" && action !== "create") {
    return { error: `invalid_action: ${String(action)}` };
  }
  const section = action === "create"
    ? undefined
    : input.sections.find((candidate) =>
      candidate.docPath === edit.docPath && candidate.heading === edit.sectionHeading
    );
  if (action !== "create" && !section) {
    return { error: `unmatched_section: ${edit.docPath} / ${edit.sectionHeading}` };
  }
  const openApi = isOpenApiSpecPath(doc.path, doc.content);
  let content = openApi && !/\.json$/i.test(doc.path)
    ? edit.content.trimEnd()
    : edit.content.trim();
  if (openApi && !/\.json$/i.test(doc.path) && action === "replace" && section) {
    content = normalizeOpenApiYamlReplace(content, edit.sectionHeading, section.body).trimEnd();
  }
  if (
    !openApi &&
    action === "replace" &&
    section!.body.length > 300 &&
    content.length < section!.body.length * 0.45
  ) {
    return {
      error:
        "replace_too_destructive: replace must preserve unchanged steps, screenshots, and sub-headings — use append or return the full updated section",
    };
  }
  const before = action === "create" ? "" : section!.body;
  let after: string;
  try {
    if (openApi) {
      after = action === "append"
        ? /\.json$/i.test(doc.path)
          ? appendJsonOpenApiSection(before, content)
          : appendYamlOpenApiSection(before, content)
        : /\.json$/i.test(doc.path)
          ? content
          : action === "replace"
            ? replaceYamlOpenApiSection(before, content)
            : content;
    } else {
      const titleLine = section
        ? headingLine(section, doc.path)
        : formatHeadingLine(edit.sectionHeading, 2, doc.path);
      after = action === "replace"
        ? (startsWithDocumentHeading(content, edit.sectionHeading, doc.path) ? content : `${titleLine}\n\n${content}`)
        : action === "append"
          ? `${before}\n\n${content}`
          : (startsWithDocumentHeading(content, edit.sectionHeading, doc.path) ? content : `${titleLine}\n\n${content}`);
    }
  } catch (error) {
    return {
      error: `invalid_openapi_edit: ${error instanceof Error ? error.message : "invalid YAML/JSON section"}`,
    };
  }
  return {
    edit: {
      action,
      documentId: doc.id,
      docPath: edit.docPath,
      sectionHeading: edit.sectionHeading,
      before,
      after,
      evidence: edit.evidence ?? [],
      docVersion: doc.version,
    },
  };
}

function proposalFromOutput(
  input: LLMInput,
  provider: "openrouter" | "ollama",
  raw: string
): LLMProviderResult {
  let parsed: ParsedResponse;
  try {
    const parsedValue: unknown = parseModelJson(raw);
    if (!parsedValue || typeof parsedValue !== "object" || Array.isArray(parsedValue)) {
      return rejected(provider, "invalid_proposal_shape: expected a JSON object");
    }
    parsed = parsedValue as ParsedResponse;
  } catch (error) {
    return rejected(
      provider,
      `invalid_json: ${error instanceof Error ? error.message : "parse failed"}`
    );
  }
  if (!Array.isArray(parsed.edits) || typeof parsed.impactStatement !== "string" || !parsed.impactStatement) {
    return rejected(provider, "invalid_proposal_shape: impactStatement and edits are required");
  }
  if (
    (parsed.uncertainties !== undefined &&
      (!Array.isArray(parsed.uncertainties) || parsed.uncertainties.some((item) => typeof item !== "string"))) ||
    (parsed.testsToRun !== undefined &&
      (!Array.isArray(parsed.testsToRun) || parsed.testsToRun.some((item) => typeof item !== "string")))
  ) {
    return rejected(provider, "invalid_proposal_shape: uncertainties and testsToRun must be string arrays");
  }

  let files;
  try {
    files = parseDiff(input.diffText);
  } catch (error) {
    return rejected(provider, `diff_parse_failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }

  // Each edit is validated on its own: one bad edit must not discard the good ones.
  const edits: Proposal["edits"] = [];
  const skipped: string[] = [];
  for (const edit of parsed.edits) {
    const label = edit && typeof edit === "object"
      ? `${String(edit.docPath)} / ${String(edit.sectionHeading)}`
      : "malformed edit";
    const built = buildEdit(input, edit);
    if ("error" in built) {
      skipped.push(`${label}: ${built.error}`);
      continue;
    }
    const single: Proposal = {
      impactStatement: parsed.impactStatement,
      uncertainties: [],
      testsToRun: [],
      signals: input.signals,
      llm: true,
      edits: [built.edit],
    };
    const invalid = validateProposal(single, input.docs, files, input.sections);
    if (invalid) {
      skipped.push(`${label}: proposal_validation_failed: ${invalid}`);
      continue;
    }
    edits.push(built.edit);
  }
  if (edits.length === 0 && skipped.length > 0) {
    return rejected(provider, skipped.join(" | "));
  }
  const proposal: Proposal = {
    impactStatement: parsed.impactStatement,
    uncertainties: [
      ...(parsed.uncertainties ?? []),
      ...skipped.map((note) => `Skipped edit, review manually: ${note}`),
    ],
    testsToRun: parsed.testsToRun ?? [],
    signals: input.signals,
    llm: true,
    edits,
  };
  // `reason` on a non-null proposal means "partially accepted"; callers may retry the skipped edits.
  return { proposal, reason: skipped.length ? skipped.join(" | ") : null };
}

function changedFiles(files: ReturnType<typeof parseDiff>) {
  return files.map((file) => file.path);
}

type Provider = "openrouter" | "ollama";

type ProviderResponse = { raw?: string; reason?: string };

async function requestModel(
  provider: Provider,
  model: string,
  system: string,
  prompt: string,
  credentials?: Pick<LLMInput, "openrouterApiKey" | "ollamaUrl">
): Promise<ProviderResponse> {
  try {
    if (provider === "openrouter") {
      const key = credentials?.openrouterApiKey || process.env.OPENROUTER_API_KEY;
      if (!key) return { reason: "OPENROUTER_API_KEY_not_configured" };
      let useJsonMode = true;
      for (let rateAttempt = 0; rateAttempt < 5; rateAttempt++) {
        const body: Record<string, unknown> = {
          model: model || process.env.OPENROUTER_MODEL || "recursive/flint-v1.0:free",
          temperature: 0,
          messages: [
            { role: "system", content: system },
            { role: "user", content: prompt },
          ],
        };
        if (useJsonMode) {
          body.response_format = { type: "json_object" };
        }
        const response = await fetch(process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${key}`,
            "HTTP-Referer": "http://localhost",
            "X-Title": "Docline",
          },
          body: JSON.stringify(body),
        });
        if (response.status === 429) {
          if (rateAttempt < 4) {
            const parsed = Number(response.headers.get("retry-after"));
            const retryAfterSec = Number.isFinite(parsed) && parsed > 0 ? parsed : 30;
            const waitMs = Math.min(Math.max(retryAfterSec, 15), 65) * 1000;
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
          const detail = (await response.text().catch(() => "")).slice(0, 200);
          return {
            reason: `openrouter_rate_limited (429): ${detail || "selected free/cloud model is temporarily busy"}`,
          }; 
        }
        if (!response.ok) {
          const detail = (await response.text().catch(() => "")).slice(0, 200);
          if (response.status === 400 && useJsonMode && /json_validate_failed|response_format/i.test(detail)) {
            useJsonMode = false;
            continue;
          }
          return { reason: `http_${response.status}: ${detail}` };
        }
        let json: { choices?: { message?: { content?: string } }[] };
        try {
          json = await response.json() as typeof json;
        } catch (error) {
          return { reason: `invalid_provider_response_json: ${error instanceof Error ? error.message : "parse failed"}` };
        }
        return json.choices?.[0]?.message?.content
          ? { raw: json.choices[0].message.content }
          : { reason: "empty_model_response" };
      }
    }

    const baseUrl = (credentials?.ollamaUrl || process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
    const response = await fetch(`${baseUrl}/api/generate`, {
      method: "POST",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        system,
        prompt,
        format: "json",
        stream: false,
        options: {
          temperature: 0,
          num_ctx: Number(process.env.OLLAMA_NUM_CTX || 8192),
        },
      }),
    });
    if (!response.ok) return { reason: `http_${response.status}` };
    let json: { response?: string };
    try {
      json = await response.json() as typeof json;
    } catch (error) {
      return { reason: `invalid_provider_response_json: ${error instanceof Error ? error.message : "parse failed"}` };
    }
    return json.response ? { raw: json.response } : { reason: "empty_model_response" };
  } catch (error) {
    return { reason: `request_failed: ${error instanceof Error ? error.message : "unknown error"}` };
  }
}

function parseImpactReport(raw: string): { report?: ImpactReport; reason?: string } {
  let value: unknown;
  try {
    value = parseModelJson(raw);
  } catch (error) {
    return { reason: `invalid_json: ${error instanceof Error ? error.message : "parse failed"}` };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { reason: "invalid_impact_report: expected a JSON object" };
  }
  const report = value as Partial<ImpactReport>;
  if (
    (report.decision !== "update_required" &&
      report.decision !== "no_update" &&
      report.decision !== "human_investigation") ||
    typeof report.technical_summary !== "string" ||
    typeof report.user_impact !== "string" ||
    !Array.isArray(report.documentation_gaps) ||
    report.documentation_gaps.some((gap) => typeof gap !== "string") ||
    !Array.isArray(report.affected_kinds) ||
    report.affected_kinds.some((kind) => !DOC_KINDS.includes(kind as DocKind)) ||
    (report.affected_docs !== undefined &&
      (!Array.isArray(report.affected_docs) ||
        report.affected_docs.some((path) => typeof path !== "string")))
  ) {
    return { reason: "invalid_impact_report: required fields or values are invalid" };
  }
  return {
    report: {
      decision: report.decision,
      technical_summary: report.technical_summary,
      user_impact: report.user_impact,
      documentation_gaps: report.documentation_gaps,
      affected_kinds: [...new Set(report.affected_kinds as DocKind[])],
      ...(report.affected_docs === undefined
        ? {}
        : { affected_docs: [...new Set(report.affected_docs as string[])] }),
    },
  };
}

function impactSystemPrompt(): string {
  return [
    "You are Docline's Impact Analyst. Analyze a release diff and its documentation section index.",
    'Return only JSON with keys: {"decision":"update_required"|"no_update"|"human_investigation","technical_summary":string,"user_impact":string,"documentation_gaps":string[],"affected_kinds":("api"|"developer"|"user"|"blog"|"other")[],"affected_docs":string[]}.',
    "List specific documentation gaps by guide in documentation_gaps. Include every document kind that needs an update in affected_kinds. Do not invent implementation details.",
    "List in affected_docs the exact docPath values from sectionIndex for documents that actually need an update based on the diff. Do not include untouched documents.",
    "Preserve exact literal strings from diffText in technical_summary and documentation_gaps, especially model IDs, API route paths, HTTP methods, request/response field names, environment variables, and numeric limits (for example, exactly 3 images).",
  ].join("\n");
}

function compactSectionIndex(sections: DocSection[]) {
  return sections.slice(0, 160).map((section) => ({
    docPath: section.docPath,
    docKind: section.docKind,
    sectionHeading: section.heading,
    snippet: section.body.replace(/\s+/g, " ").slice(0, 180),
  }));
}

async function analyzeImpactReport(
  input: LLMInput,
  provider: Provider,
  onProgress?: ProgressCallback
): Promise<ImpactReport | LLMProviderResult> {
  await onProgress?.("Pass 1/3: Analyzing release diff");
  const prompt = JSON.stringify({
    changeSummary: input.changeSummary,
    diffText: prepareDiffForLLM(
      input.diffText,
      provider === "ollama" ? 20_000 : MAX_ANALYSIS_DIFF_CHARS
    ),
    sectionIndex: compactSectionIndex(input.sections),
  });
  let correctionRequired: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await requestModel(
      provider,
      input.model,
      impactSystemPrompt(),
      correctionRequired ? JSON.stringify({ prompt: JSON.parse(prompt), correctionRequired }) : prompt,
      input
    );
    if (!response.raw) return rejected(provider, response.reason ?? "empty_model_response");
    const parsed = parseImpactReport(response.raw);
    if (parsed.report) return parsed.report;
    correctionRequired = parsed.reason ?? "invalid_impact_report";
  }
  return rejected(provider, `impact_report_rejected: ${correctionRequired ?? "retry_exhausted"}`);
}

interface DocumentContext {
  docPath: string;
  docKind: DocKind;
  sections: DocSection[];
  promptSections: DocSection[];
}

function documentContexts(input: LLMInput, report: ImpactReport): DocumentContext[] {
  const priority = new Map(report.affected_kinds.map((kind, index) => [kind, index]));
  const grouped = new Map<string, DocumentContext>();
  for (const section of input.sections) {
    let group = grouped.get(section.docPath);
    if (!group) {
      const newGroup: DocumentContext = {
        docPath: section.docPath,
        docKind: DOC_KINDS.includes(section.docKind as DocKind)
          ? section.docKind as DocKind
          : "other",
        sections: [],
        promptSections: [],
      };
      grouped.set(section.docPath, newGroup);
      group = newGroup;
    }
    group.sections.push(section);
  }
  const orderedGroups = [...grouped.values()]
    .sort((a, b) =>
      (priority.get(a.docKind) ?? DOC_KINDS.length) -
        (priority.get(b.docKind) ?? DOC_KINDS.length)
    );
  const affectedDocs = report.affected_docs ?? [];
  const matchedAffectedGroups = affectedDocs.length
    ? orderedGroups.filter((group) => affectedDocs.includes(group.docPath))
    : [];
  let selectedGroups: DocumentContext[];
  if (matchedAffectedGroups.length > 0) {
    selectedGroups = matchedAffectedGroups.slice(0, MAX_DOCUMENTS);
  } else {
    selectedGroups = [];
    for (const kind of report.affected_kinds) {
      const group = orderedGroups.find((candidate) =>
        candidate.docKind === kind && !selectedGroups.includes(candidate)
      );
      if (group) selectedGroups.push(group);
    }
    for (const group of orderedGroups) {
      if (selectedGroups.length >= MAX_DOCUMENTS) break;
      if (!selectedGroups.includes(group)) selectedGroups.push(group);
    }
  }
  return selectedGroups
    .map((group) => {
      let used = 0;
      const promptSections: DocSection[] = [];
      for (const section of group.sections) {
        const remaining = MAX_DOCUMENT_CHARS - used;
        if (remaining <= 0) break;
        const body = section.body.length <= remaining
          ? section.body
          : `${section.body.slice(0, Math.max(0, remaining - 40))}\n[section context truncated]`;
        promptSections.push({ ...section, body });
        used += body.length;
      }
      return { ...group, promptSections };
    });
}

function writerSystemPrompt(input: LLMInput, report: ImpactReport, docPath: string): string {
  const group = input.sections[0];
  const kinds = report.affected_kinds.join(", ") || "none";
  const document = input.docs.find((doc) => doc.path === docPath);
  const openApi = isOpenApiSpecPath(docPath, document?.content);
  const extension = docPath.slice(docPath.lastIndexOf(".")).toLowerCase();
  return [
    "You are Docline's Documentation Writer. Produce minimal, accurate reviewable documentation patches.",
    `House voice for ${input.productName}: ${input.tone.voice}.`,
    `Person: ${input.tone.person}. Formality (1 casual-5 formal): ${input.tone.formality}.`,
    `Rules: ${input.tone.rules.join("; ")}.`,
    `Write only the single document ${docPath}${group ? ` (${group.docKind})` : ""}.`,
    `Stage 1 affected_kinds: ${kinds}. Stage 1 documentation_gaps: ${JSON.stringify(report.documentation_gaps)}.`,
    'Return ONLY this JSON schema: {"impactStatement": string, "uncertainties": string[], "testsToRun": string[], "edits": [{"action": "replace"|"append"|"create", "docPath": string, "sectionHeading": string, "content": string, "evidence": string[]}]}',
    "Produce separate edits for EVERY affected section and gap in this document. Do not write edits for any other document.",
    "Use only supplied section context and changedFiles. Do not use or request the raw diff. For replace/append target a supplied section; for create target a supplied document with a new section or path.",
    ...(openApi ? [
      "This document is an OpenAPI/Swagger spec. Output valid YAML or JSON fragments matching the exact syntax, quoting, and indentation of the supplied section. Never use Markdown headings or prose.",
      'For "replace", return the complete updated YAML/JSON property or path item, including its key.',
      'For "append", return only new valid YAML child entries at the exact indentation, or only new JSON object members; the system will merge them into the existing property.',
      'For a "create" paths entry, set sectionHeading to "paths:/the/new/path" and return only the new path mapping for YAML or the quoted JSON path property and value for JSON. Do not prepend "## " or "paths:".',
    ] : [
      ...(extension === ".mdx" ? ["Preserve MDX frontmatter and JSX components exactly; do not rewrite or remove component tags."] : []),
      ...(extension === ".rst" ? ["Preserve reStructuredText syntax and use matching underline headings for any new headings."] : []),
      ...(extension === ".adoc" || extension === ".asciidoc" ? ["Preserve AsciiDoc syntax and use ==-style headings (matching the existing heading depth)."] : []),
      'For "replace", return the COMPLETE updated section body, preserving all still-accurate paragraphs, numbered steps, screenshots/image links, code blocks, and sub-headings. ONLY modify the specific lines, model names, endpoints, or limits that changed; never delete or summarize away unrelated setup steps or instructions.',
      'For "append", return ONLY the new prose or subsection to add to the end of the existing section; do not repeat the existing section.',
      'For "create", return the new section body; do not return a "before" field. Create a section for a documented gap when this document has no existing section for it.',
    ]),
    "Evidence must copy a changedFiles path.",
  ].join("\n");
}

async function generateProposalForDocument(
  input: LLMInput,
  provider: Provider,
  report: ImpactReport,
  context: DocumentContext,
  changed: string[]
): Promise<LLMProviderResult> {
  const scopedInput = {
    ...input,
    docs: input.docs.filter((doc) => doc.path === context.docPath),
    sections: context.sections,
  };
  const prompt = {
    impactReport: report,
    changedFiles: changed,
    document: {
      docPath: context.docPath,
      docKind: context.docKind,
      sections: context.promptSections.map((section) => ({
        sectionHeading: section.heading,
        content: section.body,
      })),
    },
  };
  let correctionRequired: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await requestModel(
      provider,
      input.model,
      writerSystemPrompt(scopedInput, report, context.docPath),
      JSON.stringify({
        ...prompt,
        ...(correctionRequired ? { correctionRequired } : {}),
      }),
      input
    );
    if (!response.raw) return rejected(provider, response.reason ?? "empty_model_response");
    const result = proposalFromOutput(scopedInput, provider, response.raw);
    if (result.proposal) return result;
    correctionRequired = result.reason ?? "The proposal was invalid. Return corrected JSON.";
  }
  return rejected(provider, `proposal_retry_exhausted: ${correctionRequired ?? "unknown validation error"}`);
}

function auditedAfter(
  edit: Proposal["edits"][number],
  section: DocSection | undefined,
  content: string,
  input: LLMInput
) {
  const document = input.docs.find((doc) => doc.path === edit.docPath);
  const openApi = isOpenApiSpecPath(edit.docPath, document?.content);
  const trimmed = openApi && !/\.json$/i.test(edit.docPath)
    ? content.trimEnd()
    : content.trim();
  if (openApi) {
    if (edit.action === "append" && /\.json$/i.test(edit.docPath)) {
      return appendJsonOpenApiSection(edit.before, trimmed);
    }
    return edit.action === "append"
      ? appendYamlOpenApiSection(edit.before, trimmed)
      : edit.action === "replace"
        ? replaceYamlOpenApiSection(edit.before, trimmed)
        : trimmed;
  }
  if (edit.action === "replace") {
    const title = section
      ? headingLine(section, edit.docPath)
      : formatHeadingLine(edit.sectionHeading, 2, edit.docPath);
    return startsWithDocumentHeading(trimmed, edit.sectionHeading, edit.docPath)
      ? trimmed
      : `${title}\n\n${trimmed}`;
  }
  if (edit.action === "append") return `${edit.before}\n\n${trimmed}`;
  const title = formatHeadingLine(edit.sectionHeading, 2, edit.docPath);
  return startsWithDocumentHeading(trimmed, edit.sectionHeading, edit.docPath)
    ? trimmed
    : `${title}\n\n${trimmed}`;
}

async function selfAuditProposal(
  input: LLMInput,
  provider: Provider,
  report: ImpactReport,
  proposal: Proposal,
  onProgress?: ProgressCallback
): Promise<Proposal> {
  const files = parseDiff(input.diffText);
  const auditedEdits = [...proposal.edits];
  for (let index = 0; index < proposal.edits.length; index++) {
    const edit = proposal.edits[index];
    const section = input.sections.find((candidate) =>
      candidate.docPath === edit.docPath && candidate.heading === edit.sectionHeading
    );
    await onProgress?.(
      `Pass 3/3: Auditing ${edit.docPath.split("/").pop() ?? edit.docPath} (${index + 1} of ${proposal.edits.length})`
    );
    const response = await requestModel(
      provider,
      input.model,
      [
        "You are Docline's documentation self-auditor.",
        "Check that the edit preserves all still-valid steps, screenshots, code blocks, and sub-headings; includes exact literal facts required by the ImpactReport for this guide; and follows every supplied house writing rule.",
        'Return only JSON: {"approved": boolean, "content": string, "reason": string}. If approved, content must be the full section body for replace, only new prose for append, or new section body for create.',
      ].join("\n"),
      JSON.stringify({
        impactReport: report,
        documentPath: edit.docPath,
        sectionHeading: edit.sectionHeading,
        originalSection: section?.body ?? null,
        edit: { action: edit.action, content: edit.after },
        writingRules: {
          voice: input.tone.voice,
          person: input.tone.person,
          formality: input.tone.formality,
          rules: input.tone.rules,
        },
      }),
      input
    );
    if (!response.raw) {
      console.warn("[docline] Self-audit failed; keeping validated draft:", response.reason);
      continue;
    }
    let audit: { approved?: boolean; content?: string; reason?: string };
    try {
      audit = parseModelJson(response.raw) as typeof audit;
    } catch (error) {
      console.warn(
        "[docline] Self-audit returned invalid JSON; keeping validated draft:",
        error instanceof Error ? error.message : "parse failed"
      );
      continue;
    }
    if (audit.approved !== true || typeof audit.content !== "string" || !audit.content.trim()) continue;
    const content = audit.content.trim();
    if (documentKind(input.docs.find((doc) => doc.path === edit.docPath)!, input) === "user" &&
        userGuideCodeLeak(content)) continue;
    if (
      edit.action === "replace" &&
      section &&
      section.body.length > 300 &&
      content.length < section.body.length * 0.45
    ) continue;
    let candidateEdit: Proposal["edits"][number];
    try {
      candidateEdit = { ...edit, after: auditedAfter(edit, section, content, input) };
    } catch (error) {
      console.warn("[docline] Self-audit returned an invalid OpenAPI edit; keeping validated draft:", error);
      continue;
    }
    const candidate: Proposal = {
      ...proposal,
      edits: auditedEdits.map((current, currentIndex) =>
        currentIndex === index ? candidateEdit : current
      ),
    };
    const invalid = validateProposal(candidate, input.docs, files, input.sections);
    if (!invalid) auditedEdits[index] = candidateEdit;
  }
  return { ...proposal, edits: auditedEdits };
}

async function generateProposalFromImpact(
  input: LLMInput,
  provider: Provider,
  report: ImpactReport,
  onProgress?: ProgressCallback
): Promise<LLMProviderResult> {
  const files = parseDiff(input.diffText);
  const contexts = documentContexts(input, report);
  if (contexts.length === 0) return rejected(provider, "no_retrieved_document_sections");
  const changed = changedFiles(files);
  const combined: Proposal = {
    impactStatement: report.technical_summary || "Documentation updates are required.",
    uncertainties: [],
    testsToRun: [],
    edits: [],
    signals: input.signals,
    llm: true,
  };
  const failures: string[] = [];
  for (let index = 0; index < contexts.length; index++) {
    if (index > 0 && provider === "openrouter") {
      await new Promise((r) => setTimeout(r, 8_000));
    }
    const context = contexts[index];
    await onProgress?.(
      `Pass 2/3: Drafting ${context.docPath.split("/").pop() ?? context.docPath} (${index + 1} of ${contexts.length})`
    );
    const result = await generateProposalForDocument(
      input,
      provider,
      report,
      context,
      changed
    );
    if (!result.proposal) {
      const failure = `${context.docPath}: drafting failed (${result.reason ?? "unknown error"}); review this guide manually.`;
      failures.push(failure);
      continue;
    }
    combined.edits.push(...result.proposal.edits);
    combined.uncertainties.push(...result.proposal.uncertainties);
    combined.testsToRun.push(...result.proposal.testsToRun);
  }
  if (combined.edits.length === 0) {
    return rejected(provider, failures.join(" ") || "no_reviewable_edits");
  }
  combined.uncertainties.push(...failures);
  const invalid = validateProposal(combined, input.docs, files, input.sections);
  if (invalid) return rejected(provider, `combined_proposal_validation_failed: ${invalid}`);
  return {
    proposal: input.thoroughAudit === false
      ? combined
      : await selfAuditProposal(input, provider, report, combined, onProgress),
    reason: null,
  };
}

async function requestWithRetry(
  input: LLMInput,
  provider: Provider,
  onProgress?: ProgressCallback
): Promise<LLMProviderResult> {
  let impact: ImpactReport | LLMProviderResult;
  try {
    impact = await analyzeImpactReport(input, provider, onProgress);
  } catch (error) {
    return rejected(provider, `impact_analysis_failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }
  if ("proposal" in impact) return impact;
  try {
    return await generateProposalFromImpact(input, provider, impact, onProgress);
  } catch (error) {
    return rejected(provider, `proposal_generation_failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }
}

export async function tryOpenRouter(
  input: LLMInput,
  onProgress?: ProgressCallback
): Promise<LLMProviderResult> {
  return requestWithRetry(input, "openrouter", onProgress);
}

export async function tryOllama(
  input: LLMInput,
  onProgress?: ProgressCallback
): Promise<LLMProviderResult> {
  return requestWithRetry(input, "ollama", onProgress);
}

/** Local deterministic drafting — always available, evidence-linked. */
export function localProposal(input: {
  diffText: string;
  tone: ToneProfileLite;
  docs: DocLike[];
}): Proposal {
  const files = parseDiff(input.diffText);
  const signals = extractSignals(files);
  return buildProposal({ docs: input.docs, files, signals, tone: input.tone, diffText: input.diffText });
}
