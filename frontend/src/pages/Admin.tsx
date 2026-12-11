import { useState, type FormEvent } from "react";

// Admin page (AIrHack Level 3): add or edit knowledge-base rows. The password is kept in
// memory only (never localStorage) and sent as a Bearer header; the server checks it in
// constant time and locks an IP after 5 wrong tries. Every row goes through the same
// trust rules as the CSV, so an injected or scam row is quarantined, not answered.

interface Row {
  pid: string;
  title: string;
  answer: string;
  url: string;
  date: string;
  lang: string;
  unsafe: string | null;
  region: string | null;
  outdated: boolean;
  official: boolean;
  edited: boolean;
}

const EMPTY = { id: "", title: "", text: "", source_url: "", last_updated: "", language: "en" };

async function call<T>(path: string, pw: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method: "GET", headers: { Authorization: `Bearer ${pw}` } };
  if (body) {
    init.method = "POST";
    init.headers = { Authorization: `Bearer ${pw}`, "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  if (res.status === 401) throw new Error("Wrong password.");
  if (res.status === 429) throw new Error("Too many tries. Locked for 10 minutes.");
  if (res.status === 422) throw new Error("Check the fields: id = letters/digits, text 1-2000 characters.");
  if (!res.ok) throw new Error("Admin is unavailable.");
  return (await res.json()) as T;
}

export function Admin() {
  const [pw, setPw] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [filter, setFilter] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function login(e: FormEvent) {
    e.preventDefault();
    setStatus(null);
    try {
      setRows((await call<{ rows: Row[] }>("/api/admin/rows", pw)).rows);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Error");
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setStatus("Saving and re-indexing…");
    try {
      const r = await call<{ seconds: number; entries: number; flags: Record<string, unknown> }>("/api/admin/rows", pw, form);
      const f = r.flags;
      setStatus(
        `Saved ${form.id}. Re-indexed ${r.entries} passages in ${r.seconds}s.` +
          (f.unsafe ? ` QUARANTINED: ${String(f.unsafe)}.` : "") +
          (f.region ? " Flagged: other region." : "") +
          (f.outdated ? " Flagged: outdated." : ""),
      );
      setRows((await call<{ rows: Row[] }>("/api/admin/rows", pw)).rows);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  const field = (k: keyof typeof EMPTY, label: string, long = false) => (
    <label className="flex flex-col gap-1 text-small text-fog">
      {label}
      {long ? (
        <textarea
          value={form[k]}
          maxLength={2000}
          rows={4}
          onChange={(e) => setForm({ ...form, [k]: e.target.value })}
          className="rounded-chip border border-rule bg-ink/70 px-3 py-2 text-paper"
        />
      ) : (
        <input
          value={form[k]}
          onChange={(e) => setForm({ ...form, [k]: e.target.value })}
          className="rounded-chip border border-rule bg-ink/70 px-3 py-2 text-paper"
        />
      )}
    </label>
  );

  const shown = (rows ?? []).filter((r) => `${r.pid} ${r.title} ${r.answer}`.toLowerCase().includes(filter.toLowerCase()));

  return (
    <main className="px-3 pb-6 pt-[4.5rem] sm:px-[4vw] sm:pt-20">
      <div className="glass mx-auto max-w-5xl space-y-4 rounded-panel p-5">
        <h1 className="font-display text-h3 font-extrabold font-stretch-expanded">Admin: knowledge base</h1>
        {rows === null ? (
          <form onSubmit={login} className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-small text-fog">
              Admin password
              <input
                type="password"
                autoComplete="current-password"
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                className="rounded-chip border border-rule bg-ink/70 px-3 py-2 text-paper"
              />
            </label>
            <button type="submit" className="h-10 rounded-chip bg-signal px-4 font-semibold text-ink">
              Sign in
            </button>
          </form>
        ) : (
          <>
            <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
              {field("id", "ID (existing id = edit, new id = add)")}
              {field("title", "Title")}
              <div className="sm:col-span-2">{field("text", "Text (shown verbatim as the answer)", true)}</div>
              {field("source_url", "Source URL")}
              {field("last_updated", "Last updated (YYYY-MM-DD)")}
              {field("language", "Language (en / ur / roman_ur)")}
              <div className="flex items-end gap-2">
                <button type="submit" disabled={busy || !form.id || !form.text} className="h-10 rounded-chip bg-signal px-4 font-semibold text-ink disabled:opacity-40">
                  Save + re-index
                </button>
                <button type="button" onClick={() => setForm(EMPTY)} className="h-10 rounded-chip border border-rule px-4 text-fog">
                  New row
                </button>
              </div>
            </form>
            {status && <p className="text-small text-warn">{status}</p>}
            <input
              placeholder="Filter rows…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="w-full rounded-chip border border-rule bg-ink/70 px-3 py-2 text-paper"
            />
            <div className="max-h-[50vh] overflow-y-auto">
              <table className="w-full text-left text-small">
                <thead className="text-fog">
                  <tr>
                    <th className="p-1">ID</th>
                    <th className="p-1">Title</th>
                    <th className="p-1">Date</th>
                    <th className="p-1">Flags</th>
                    <th className="p-1" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.pid} className="border-t border-rule align-top">
                      <td className="p-1 font-mono">{r.pid}</td>
                      <td className="p-1" dir="auto">
                        {r.title}
                      </td>
                      <td className="p-1 text-fog">{r.date}</td>
                      <td className="p-1">
                        {r.unsafe && <span className="text-alarm">quarantined </span>}
                        {r.region && <span className="text-warn">region </span>}
                        {r.outdated && <span className="text-warn">old </span>}
                        {r.official && <span className="text-ok">official </span>}
                        {r.edited && <span className="text-signal">edited</span>}
                      </td>
                      <td className="p-1">
                        <button
                          type="button"
                          className="text-signal underline"
                          onClick={() =>
                            setForm({ id: r.pid, title: r.title, text: r.answer, source_url: r.url, last_updated: r.date, language: r.lang })
                          }
                        >
                          edit
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
