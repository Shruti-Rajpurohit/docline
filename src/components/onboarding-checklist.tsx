"use client";

import { useCallback, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CheckCircle2, Circle, X } from "lucide-react";

const STORAGE_EVENT = "docline-onboarding-storage";

export interface OnboardingStep {
  id: string;
  title: string;
  description: string;
  href: string;
  done: boolean;
}

function notifyStorageChange() {
  window.dispatchEvent(new Event(STORAGE_EVENT));
}

export function OnboardingChecklist({
  organizationId,
  steps,
}: {
  organizationId: string;
  steps: OnboardingStep[];
}) {
  const storageKey = `docline-onboarding-dismissed:${organizationId}`;
  const subscribe = useCallback((callback: () => void) => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) callback();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(STORAGE_EVENT, callback);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(STORAGE_EVENT, callback);
    };
  }, [storageKey]);
  const getSnapshot = useCallback(
    () => window.localStorage.getItem(storageKey) === "1",
    [storageKey]
  );
  const dismissed = useSyncExternalStore(subscribe, getSnapshot, () => false);
  const complete = steps.every((step) => step.done);

  if (dismissed || complete) return null;

  return (
    <section className="card mb-5 p-5" aria-label="Getting started checklist">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="kicker">Getting started</p>
          <h2 className="mt-1 text-[16px] font-semibold text-snow">Set up your first documentation workflow</h2>
          <p className="mt-1 text-[11px] text-fog">
            Complete these steps to get your first product release ready for review.
          </p>
        </div>
        <button
          type="button"
          aria-label="Dismiss getting started checklist"
          onClick={() => {
            window.localStorage.setItem(storageKey, "1");
            notifyStorageChange();
          }}
          className="rounded-md p-1 text-fog hover:bg-panel-2 hover:text-snow"
        >
          <X size={15} />
        </button>
      </div>
      <ol className="mt-4 grid gap-2 sm:grid-cols-2">
        {steps.map((step) => (
          <li key={step.id}>
            <Link
              href={step.href}
              className="flex h-full items-start gap-3 rounded-lg border border-hairline bg-panel-2/50 p-3 transition-colors hover:border-mint/30"
            >
              {step.done
                ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-mint" />
                : <Circle size={16} className="mt-0.5 shrink-0 text-fog" />}
              <span>
                <span className={`block text-[12px] font-medium ${step.done ? "text-fog line-through" : "text-snow"}`}>
                  {step.title}
                </span>
                <span className="mt-1 block text-[10px] leading-relaxed text-fog">{step.description}</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function ShowSetupGuideButton({ organizationId }: { organizationId: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => {
        window.localStorage.removeItem(`docline-onboarding-dismissed:${organizationId}`);
        notifyStorageChange();
        router.push("/");
      }}
      className="rounded-lg border border-hairline px-3 py-2 text-[11px] font-medium text-snow transition-colors hover:border-mint/40 hover:text-mint"
    >
      Show setup guide
    </button>
  );
}
