"use client";

import { useEffect, useState, type FormEvent } from "react";

type Settings = {
  hasGithubToken: boolean;
  hasOpenrouterKey: boolean;
  hasSlackWebhook: boolean;
  ollamaUrl: string;
  slackWebhookUrl: string;
  notificationEmail: string;
};

const EMPTY: Settings = {
  hasGithubToken: false,
  hasOpenrouterKey: false,
  hasSlackWebhook: false,
  ollamaUrl: "",
  slackWebhookUrl: "",
  notificationEmail: "",
};

export function WorkspaceIntegrations() {
  const [settings, setSettings] = useState<Settings>(EMPTY);
  const [githubToken, setGithubToken] = useState("");
  const [openrouterKey, setOpenrouterKey] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/org/settings")
      .then(async (response) => {
        const data = await response.json() as Settings & { error?: string };
        if (!response.ok) throw new Error(data.error || "Could not load workspace integrations.");
        setSettings(data);
      })
      .catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Could not load integrations."));
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/org/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          githubToken,
          openrouterKey,
          ollamaUrl: settings.ollamaUrl,
          slackWebhookUrl: settings.slackWebhookUrl,
          notificationEmail: settings.notificationEmail,
        }),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || "Could not save integrations.");
      const refreshed = await fetch("/api/org/settings");
      const saved = await refreshed.json() as Settings;
      setSettings(saved);
      setGithubToken("");
      setOpenrouterKey("");
      setMessage("Workspace integrations saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save integrations.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card p-5">
      <h2 className="text-[15px] font-semibold text-snow">Workspace Integrations &amp; API Keys</h2>
      <p className="mt-1 text-[12px] text-fog">Credentials are encrypted at rest and never returned to the browser.</p>
      <form onSubmit={save} className="mt-4 grid gap-3 sm:grid-cols-2">
        <label className="text-[11px] text-fog">
          GitHub fine-grained token {settings.hasGithubToken && <span className="text-mint">(configured; blank keeps current)</span>}
          <input type="password" autoComplete="new-password" value={githubToken} onChange={(e) => setGithubToken(e.target.value)} className="input mt-1 w-full" />
        </label>
        <label className="text-[11px] text-fog">
          OpenRouter API key {settings.hasOpenrouterKey && <span className="text-mint">(configured; blank keeps current)</span>}
          <input type="password" autoComplete="new-password" value={openrouterKey} onChange={(e) => setOpenrouterKey(e.target.value)} className="input mt-1 w-full" />
        </label>
        <label className="text-[11px] text-fog">
          Ollama URL
          <input value={settings.ollamaUrl} onChange={(e) => setSettings({ ...settings, ollamaUrl: e.target.value })} placeholder="http://127.0.0.1:11434" className="input mt-1 w-full" />
        </label>
        <label className="text-[11px] text-fog">
          Slack webhook {settings.hasSlackWebhook && <span className="text-mint">(configured; blank keeps current)</span>}
          <input type="password" autoComplete="new-password" value={settings.slackWebhookUrl} onChange={(e) => setSettings({ ...settings, slackWebhookUrl: e.target.value })} placeholder={settings.hasSlackWebhook ? "Stored securely" : "https://hooks.slack.com/services/..."} className="input mt-1 w-full" />
        </label>
        <label className="text-[11px] text-fog sm:col-span-2">
          Notification email
          <input type="email" value={settings.notificationEmail} onChange={(e) => setSettings({ ...settings, notificationEmail: e.target.value })} className="input mt-1 w-full sm:max-w-md" />
        </label>
        <div className="flex items-center gap-3 sm:col-span-2">
          <button disabled={busy} className="btn-primary disabled:opacity-60">{busy ? "Saving…" : "Save integrations"}</button>
          {message && <span role="status" className="text-[11px] text-fog">{message}</span>}
        </div>
      </form>
    </div>
  );
}

export function TeamMemberForm() {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      const response = await fetch("/api/team/members", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: data.get("name"),
          email: data.get("email"),
          temporaryPassword: data.get("temporaryPassword"),
          role: data.get("role"),
        }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "Could not add workspace member.");
      form.reset();
      setMessage("Member added. Share the temporary password securely.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not add workspace member.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card p-5">
      <h2 className="text-[15px] font-semibold text-snow">Add a team member</h2>
      <p className="mt-1 text-[12px] text-fog">Approvers can add Writers, Reviewers, or other Approvers.</p>
      <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-2">
        <input required name="name" placeholder="Name" className="input" />
        <input required name="email" type="email" placeholder="Email" className="input" />
        <input required name="temporaryPassword" type="password" minLength={8} placeholder="Temporary password (8+ characters)" className="input" />
        <select name="role" className="input">
          <option value="WRITER">Writer</option>
          <option value="REVIEWER">Reviewer</option>
          <option value="APPROVER">Approver</option>
        </select>
        <div className="flex items-center gap-3 sm:col-span-2">
          <button disabled={busy} className="btn-secondary disabled:opacity-60">{busy ? "Adding…" : "Add member"}</button>
          {message && <span role="status" className="text-[11px] text-fog">{message}</span>}
        </div>
      </form>
    </div>
  );
}
