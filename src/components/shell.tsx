"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BookOpen,
  CircleDollarSign,
  HelpCircle,
  Menu,
  History,
  LayoutDashboard,
  Moon,
  Package,
  Rocket,
  Settings2,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import { cx } from "@/lib/time";

export type Role = "WRITER" | "REVIEWER" | "APPROVER";

export interface IdentityUser {
  id: string;
  name: string;
  role: string;
  email: string;
}

interface WorkspaceSummary {
  name: string;
  plan: string;
  planName: string;
  runCredits: number;
  monthlyRuns: number;
  creditsResetAt: string;
}

const ROLE_ORDER: Role[] = ["WRITER", "REVIEWER", "APPROVER"];
const ROLE_LABEL: Record<Role, string> = {
  WRITER: "Writer",
  REVIEWER: "Reviewer",
  APPROVER: "Approver",
};

const RoleContext = createContext<{
  /** Signed-in workspace identity (server-issued cookie); null when signed out. */
  actor: IdentityUser | null;
  role: Role | null;
  demoUsers: IdentityUser[];
  mode: "demo" | "sso";
  demoAllowed: boolean;
  workspace: WorkspaceSummary | null;
  loading: boolean;
  signIn: (userId: string) => Promise<void>;
  signOut: () => Promise<void>;
}>({
  actor: null,
  role: null,
  demoUsers: [],
  mode: "demo",
  demoAllowed: false,
  workspace: null,
  loading: true,
  signIn: async () => {},
  signOut: async () => {},
});

export const useRole = () => useContext(RoleContext);

const NAV = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/runs/new", label: "New run", icon: Rocket },
  { href: "/products", label: "Products", icon: Package },
  { href: "/docs", label: "Documentation", icon: BookOpen },
  { href: "/activity", label: "Activity", icon: History },
  { href: "/billing", label: "Plans & Credits", icon: CircleDollarSign },
  { href: "/help", label: "Help & Guide", icon: HelpCircle },
  { href: "/settings", label: "Settings", icon: Settings2 },
];

function Logo() {
  return (
    <div className="flex items-center gap-2.5">
      <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden>
        <rect x="1" y="1" width="24" height="24" rx="6" fill="var(--color-panel)" stroke="var(--color-hairline-2)" />
        <path d="M8 8.5h6.2L18 12.3v.2" stroke="var(--color-mint)" strokeWidth="1.6" strokeLinecap="round" fill="none" />
        <path d="M18 12.5v3.2c0 1-.8 1.8-1.8 1.8H8" stroke="var(--color-fog)" strokeWidth="1.4" strokeLinecap="round" fill="none" />
        <circle cx="8" cy="17.5" r="1.4" fill="var(--color-mint)" />
        <circle cx="8" cy="8.5" r="1.4" fill="var(--color-snow)" />
      </svg>
      <div className="leading-tight">
        <div className="text-[13.5px] font-semibold tracking-tight text-snow">Docline</div>
        <div className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-fog">
          doc pipeline
        </div>
      </div>
    </div>
  );
}

export function Shell({
  children,
  pendingCount,
  authenticated,
  authFallback,
}: {
  children: ReactNode;
  pendingCount: number;
  authenticated: boolean;
  authFallback: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [actor, setActor] = useState<IdentityUser | null>(null);
  const [demoUsers, setDemoUsers] = useState<IdentityUser[]>([]);
  const [mode, setMode] = useState<"demo" | "sso">("demo");
  const [demoAllowed, setDemoAllowed] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [signOutError, setSignOutError] = useState("");

  useEffect(() => {
    const savedTheme = window.localStorage.getItem("docline-theme");
    const initialTheme = savedTheme === "light" || savedTheme === "dark"
      ? savedTheme
      : "light";
    document.documentElement.dataset.theme = initialTheme;
  }, []);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileNavOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, []);

  function toggleTheme() {
    const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = nextTheme;
    window.localStorage.setItem("docline-theme", nextTheme);
  }

  // Identity comes from the server-issued HttpOnly session cookie — the
  // browser cannot mint or escalate a role; it can only ask to be signed in
  // as an existing workspace user.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/identity")
      .then((r) => r.json())
      .then((data: { actor: IdentityUser | null; mode: "demo" | "sso"; demoUsers?: IdentityUser[]; demoAllowed?: boolean; workspace?: WorkspaceSummary | null }) => {
        if (cancelled) return;
        setActor(data.actor);
        setMode(data.mode ?? "demo");
        setDemoUsers(data.demoUsers ?? []);
        setDemoAllowed(data.demoAllowed === true);
        setWorkspace(data.workspace ?? null);
        setLoading(false);
      })
      .catch(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const signIn = async (userId: string) => {
    const res = await fetch("/api/identity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId }),
    });
    if (res.ok) {
      const data = (await res.json()) as { actor: IdentityUser };
      setActor(data.actor);
    }
  };

  const signOut = async () => {
    const response = await fetch("/api/auth/logout", { method: "POST" });
    if (!response.ok) throw new Error("Could not sign out.");
    setActor(null);
    setWorkspace(null);
    router.replace("/");
    router.refresh();
  };

  const role = (actor?.role as Role | null) ?? null;

  return (
    <RoleContext.Provider value={{ actor, role, demoUsers, mode, demoAllowed, workspace, loading, signIn, signOut }}>
      <div className="min-h-screen bg-ink">
        {mobileNavOpen && (
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileNavOpen(false)}
            className="fixed inset-0 z-30 bg-black/55 backdrop-blur-[2px] lg:hidden"
          />
        )}
        <aside id="primary-navigation" className={cx(
          "fixed inset-y-0 left-0 z-40 flex w-[280px] flex-col overflow-y-auto border-r border-hairline bg-panel transition-transform duration-200 lg:w-[228px] lg:translate-x-0",
          mobileNavOpen ? "translate-x-0" : "-translate-x-full"
        )}>
          <div className="px-4 pt-5 pb-4 border-b border-hairline">
            <div className="flex items-center justify-between">
              <Logo />
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileNavOpen(false)}
                className="rounded-lg p-2 text-fog hover:bg-panel-2 hover:text-snow lg:hidden"
              >
                <X size={17} />
              </button>
            </div>
          </div>
          <nav aria-label="Primary navigation" className="flex-1 space-y-0.5 px-2.5 py-3">
            {NAV.map((item) => {
              const active =
                item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              const showBadge = item.href === "/" && pendingCount > 0;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileNavOpen(false)}
                  className={cx(
                    "group flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[13px] transition-colors",
                    active
                      ? "bg-panel-2 text-snow"
                      : "text-fog hover:bg-panel-2 hover:text-snow/90"
                  )}
                >
                  <item.icon
                    size={15}
                    strokeWidth={1.8}
                    className={active ? "text-mint" : "text-fog group-hover:text-snow/80"}
                  />
                  <span className="flex-1">{item.label}</span>
                  {showBadge && (
                    <span className="rounded-full bg-amberish/15 px-1.5 py-px font-mono text-[10px] text-amberish">
                      {pendingCount}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          <div className="border-t border-hairline p-3">
            <button
              type="button"
              onClick={toggleTheme}
              className="mb-3 flex w-full items-center gap-2 rounded-lg border border-hairline px-2.5 py-2 text-left text-[12px] text-fog transition-colors hover:border-hairline-2 hover:bg-panel-2 hover:text-snow"
              aria-label="Toggle light and dark theme"
            >
              <span className="theme-icon-light-mode"><Sun size={14} /></span>
              <span className="theme-icon-dark-mode"><Moon size={14} /></span>
              <span>Toggle theme</span>
            </button>
            {demoAllowed && <div className="mb-2 flex items-center gap-1.5 px-1">
              <ShieldCheck size={12} className="text-fog" />
              <span className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-fog">
                {mode === "sso" ? "SSO identity" : "Sign in as"}
              </span>
            </div>}
            {demoAllowed && <>
            <div className="rounded-xl border border-hairline bg-panel-2 p-1">
              {ROLE_ORDER.map((r) => {
                const candidates = demoUsers.filter((u) => u.role === r);
                const user =
                  candidates.find((u) => u.id === actor?.id) ?? candidates[0] ?? null;
                const active = actor?.role === r;
                return (
                  <button
                    key={r}
                    disabled={mode === "sso" || loading || !user}
                    onClick={() => user && signIn(user.id)}
                    className={cx(
                      "flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors",
                      active
                        ? "bg-panel text-snow"
                        : "text-fog hover:text-snow/80",
                      (mode === "sso" || !user) && "cursor-not-allowed opacity-60"
                    )}
                  >
                    <span>{ROLE_LABEL[r]}</span>
                    <span className="font-mono text-[10px] text-fog">
                      {user ? user.name.split(" ")[0] : "—"}
                    </span>
                  </button>
                );
              })}
            </div>
            </>}
            <div className="mt-3 rounded-xl border border-hairline bg-panel-2 p-3">
              {actor ? (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[12px] font-medium text-snow/90">{actor.name}</div>
                      <div className="truncate font-mono text-[9.5px] text-fog">{actor.email}</div>
                    </div>
                    {workspace && (
                      <Link href="/billing" className="shrink-0 rounded-full border border-mint/30 bg-mint-dim px-2 py-0.5 text-[9px] font-medium text-mint">
                        {workspace.planName}
                      </Link>
                    )}
                  </div>
                  {workspace && (
                    <div className="mt-2 text-[10px] text-fog">
                      {workspace.runCredits === -1
                        ? "Unlimited runs"
                        : `${workspace.runCredits}/${workspace.monthlyRuns} runs this month`}
                    </div>
                  )}
                  {mode !== "sso" && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setSignOutError("");
                          void signOut().catch((error: unknown) => {
                            setSignOutError(error instanceof Error ? error.message : "Could not sign out.");
                          });
                        }}
                        className="mt-2 w-full rounded-md border border-hairline px-2 py-1.5 text-left text-[10px] text-fog transition-colors hover:border-hairline-2 hover:text-snow"
                      >
                        Sign out
                      </button>
                      {signOutError && <p role="alert" className="mt-1 text-[10px] text-coral">{signOutError}</p>}
                    </>
                  )}
                </>
              ) : (
                <>
                  <div className="text-[12px] font-medium text-snow/90">Not signed in</div>
                  <div className="font-mono text-[10px] text-fog">
                    {loading ? "checking session…" : "pick an identity above"}
                  </div>
                </>
              )}
            </div>
          </div>
        </aside>

        <div className="relative min-w-0 lg:pl-[228px]">
          <header className="sticky top-0 z-20 flex items-center justify-between border-b border-hairline bg-panel/95 px-4 py-2.5 backdrop-blur sm:px-6 lg:hidden">
            <button
              type="button"
              aria-label="Open navigation menu"
              aria-controls="primary-navigation"
              aria-expanded={mobileNavOpen}
              onClick={() => setMobileNavOpen(true)}
              className="rounded-lg border border-hairline p-2 text-snow hover:bg-panel-2"
            >
              <Menu size={17} />
            </button>
            <Logo />
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle light and dark theme"
              className="rounded-lg border border-hairline p-2 text-fog hover:bg-panel-2 hover:text-snow"
            >
              <span className="theme-icon-light-mode"><Sun size={14} /></span>
              <span className="theme-icon-dark-mode"><Moon size={14} /></span>
            </button>
          </header>
          <div className="dotgrid pointer-events-none absolute inset-x-0 top-0 h-[420px]" />
          <div className="glow-mint pointer-events-none absolute inset-x-0 top-0 h-[340px]" />
          <main className="relative mx-auto min-h-screen max-w-[1180px] px-4 pb-24 pt-5 sm:px-6 lg:px-8 lg:pt-8">
            {authenticated || pathname === "/reset-password" ? children : authFallback}
          </main>
        </div>
      </div>
    </RoleContext.Provider>
  );
}
