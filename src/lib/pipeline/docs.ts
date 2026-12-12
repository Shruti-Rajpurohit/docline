import { basename, isAbsolute, relative, resolve, sep } from "node:path";

const DOC_EXTENSIONS = new Set([".md", ".mdx", ".markdown", ".rst", ".adoc", ".asciidoc"]);
const OPENAPI_FILE = /(^|\/)(openapi|swagger|api[-_]?spec|asyncapi)[^/]*\.(ya?ml|json)$/i;
const API_SPEC_EXTENSIONS = new Set([".yaml", ".yml", ".json"]);

export type DocumentKind = "api" | "developer" | "user" | "blog" | "other";

export function isCandidateApiSpecPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+/, "");
  const lower = normalized.toLowerCase();
  const fileName = lower.slice(lower.lastIndexOf("/") + 1);
  if (
    /(^|\/)\.github(?:\/|$)/i.test(normalized) ||
    /(^|\/)node_modules(?:\/|$)/i.test(normalized) ||
    /(^|\/)(?:package(?:-lock)?|composer)\.json$/i.test(normalized) ||
    /(^|\/)(?:tsconfig[^/]*|jsconfig)\.json$/i.test(normalized) ||
    /(^|\/)docker-compose[^/]*\.ya?ml$/i.test(normalized) ||
    /(^|\/)pnpm-lock\.yaml$/i.test(normalized) ||
    /(^|\/)\.(?:eslintrc|prettierrc)(?:[^/]*)$/i.test(normalized) ||
    /^\.eslintrc(?:[^/]*)$/i.test(fileName) ||
    /^\.prettierrc(?:[^/]*)$/i.test(fileName)
  ) {
    return false;
  }
  const extension = lower.slice(lower.lastIndexOf("."));
  return API_SPEC_EXTENSIONS.has(extension);
}

export function isOpenApiContent(path: string, content: string): boolean {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  if (extension === ".yaml" || extension === ".yml") {
    return /^(openapi|swagger|asyncapi)\s*:/m.test(content);
  }
  if (extension !== ".json") return false;
  try {
    const parsed: unknown = JSON.parse(content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    return ["openapi", "swagger", "asyncapi"].some((key) =>
      Object.prototype.hasOwnProperty.call(parsed, key)
    );
  } catch {
    return /^\s*\{\s*"(?:openapi|swagger|asyncapi)"\s*:/.test(content);
  }
}

export function classifyDocumentKind(path: string, content?: string): DocumentKind {
  const value = path.toLowerCase();
  if (
    (content !== undefined && isOpenApiContent(path, content)) ||
    OPENAPI_FILE.test(path) ||
    /(^|\/)(api|reference|openapi)(\/|[-_.]|$)/.test(value)
  ) return "api";
  if (/(^|\/)(developer|setup|sdk|contributing)(\/|[-_.]|$)/.test(value)) return "developer";
  if (/(^|\/)(user|guide|tutorial)(\/|[-_.]|$)/.test(value)) return "user";
  if (/(^|\/)(blog|changelog|release|releases)(\/|[-_.]|$)/.test(value)) return "blog";
  return "other";
}

export function isDocumentationFile(path: string): boolean {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  return DOC_EXTENSIONS.has(extension) || OPENAPI_FILE.test(path);
}

export function documentTitle(path: string, content: string): string {
  const heading = /^#\s+(.+)$/m.exec(content)?.[1]?.trim();
  return heading || basename(path).replace(/\.[^.]+$/, "").replace(/[-_]/g, " ");
}

export function resolveRepositoryPath(path: string): string {
  if (!isAbsolute(path)) throw new Error("Repository paths must be absolute.");
  const candidate = resolve(path);
  const configuredRoots = (process.env.REPOSITORY_ROOTS ?? `${process.cwd()}/repos`)
    .split(",")
    .map((root) => resolve(root.trim()))
    .filter(Boolean);
  if (!configuredRoots.some((root) => {
    const subpath = relative(root, candidate);
    return subpath === "" || (!subpath.startsWith(`..${sep}`) && subpath !== ".." && !isAbsolute(subpath));
  })) {
    throw new Error("Repository path must be inside one of the configured REPOSITORY_ROOTS.");
  }
  return candidate;
}

export function normalizeDocsRoot(root: string): string {
  const normalized = root.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (normalized.split("/").includes("..")) throw new Error("Documentation root cannot contain '..'.");
  return normalized === "." ? "" : normalized;
}

