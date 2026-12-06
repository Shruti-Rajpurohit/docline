"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

export function ResetPasswordForm({ token: initialToken }: { token: string }) {
  const token = initialToken;
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [complete, setComplete] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (password !== confirmation) {
      setError("Passwords do not match.");
      return;
    }
    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Could not reset your password.");
      setComplete(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not reset your password.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto mt-16 max-w-md">
      <div className="card p-6 sm:p-8">
        <h1 className="text-center text-[18px] font-semibold text-snow">
          {complete ? "Password updated" : "Set a new password"}
        </h1>
        {complete ? (
          <>
            <p className="mt-3 text-center text-[12px] text-fog">Your password has been changed. You can now sign in.</p>
            <Link href="/" className="btn-primary mt-5 flex justify-center">Return to sign in</Link>
          </>
        ) : (
          <>
            <p className="mt-2 text-center text-[12px] text-fog">Choose a password with at least 8 characters.</p>
            {!token && <p role="alert" className="mt-4 text-[12px] text-red-400">This reset link is missing its token. Request another link from sign in.</p>}
            <form onSubmit={submit} className="mt-5 space-y-3">
              <label className="block text-[11px] text-fog">
                New password
                <input required minLength={8} maxLength={256} type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className="input mt-1 w-full" />
              </label>
              <label className="block text-[11px] text-fog">
                Confirm new password
                <input required minLength={8} maxLength={256} type="password" autoComplete="new-password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} className="input mt-1 w-full" />
              </label>
              {error && <p role="alert" className="text-[11px] text-red-400">{error}</p>}
              <button disabled={!token || submitting} className="btn-primary w-full justify-center disabled:opacity-60">
                {submitting ? "Updating…" : "Set new password"}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
