import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useApp, useLive } from "../app/AppContext";
import { queryMicPermission, type MicPermission } from "../audio/capture";
import { formatDuration } from "../core/time";
import type { AppSettings } from "../core/settings";
import { platformKind } from "../platform";
import { Field, PageHeader, Toggle } from "../ui/components";
import { ShieldIcon } from "../ui/icons";

function Section({ title, children, desc }: { title: string; desc?: ReactNode; children: ReactNode }) {
  return (
    <section className="card p-5">
      <h2 className="font-display text-xl font-semibold">{title}</h2>
      {desc && <p className="mt-1 text-sm text-[var(--text-dim)]">{desc}</p>}
      <div className="mt-4 space-y-3">{children}</div>
    </section>
  );
}

function Slider({ label, value, min, max, step, format, onChange, hint }: { label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onChange: (v: number) => void; hint?: string }) {
  return (
    <div>
      <div className="flex justify-between text-sm font-semibold">
        <span>{label}</span>
        <span className="num text-[var(--text-dim)]">{format(value)}</span>
      </div>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full" />
      {hint && <div className="text-xs text-[var(--text-dim)]">{hint}</div>}
    </div>
  );
}

function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Settings() {
  const { settings, saveSettings, store, toast, invalidate, live: ctl } = useApp();
  const live = useLive();
  const [perm, setPerm] = useState<MicPermission>("prompt");
  const [counts, setCounts] = useState<Record<string, number>>({});
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(settings.displayName);

  useEffect(() => {
    void queryMicPermission().then(setPerm);
    void store.counts().then(setCounts);
  }, [store, live.mic]);

  const set = <K extends keyof AppSettings>(k: K) => (v: AppSettings[K]) => void saveSettings({ [k]: v } as Partial<AppSettings>).catch((e) => toast(String(e.message ?? e), "error"));
  const stamp = new Date().toISOString().slice(0, 10);

  return (
    <div>
      <PageHeader eyebrow="Settings" title="Make it yours">
        <Link className="btn" to="/instruments">
          Instruments
        </Link>
        <Link className="btn" to="/account">
          Account
        </Link>
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Profile & appearance">
          <Field label="Display name">
            <div className="flex gap-2">
              <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
              <button className="btn" disabled={!name.trim() || name === settings.displayName} onClick={() => set("displayName")(name.trim())}>
                Save
              </button>
            </div>
          </Field>
          <div>
            <div className="mb-1 text-sm font-semibold">Theme</div>
            <div className="flex gap-1">
              {(["system", "dark", "light"] as const).map((t) => (
                <button key={t} aria-pressed={settings.theme === t} onClick={() => set("theme")(t)} className={`rounded-full px-4 py-1.5 text-sm font-bold capitalize ${settings.theme === t ? "bg-[var(--text)] text-[var(--bg)]" : "bg-[var(--surface-2)]"}`}>
                  {t}
                </button>
              ))}
            </div>
          </div>
          <Field label="Week starts on">
            <select className="input" value={settings.weekStart} onChange={(e) => set("weekStart")(Number(e.target.value) as 0 | 1)}>
              <option value={1}>Monday</option>
              <option value={0}>Sunday</option>
            </select>
          </Field>
        </Section>

        <Section title="Microphone" desc="JamTime never turns the microphone on by itself. It runs only while the red indicator is visible.">
          <div className="flex items-center justify-between rounded-xl bg-[var(--surface-2)] p-3 text-sm">
            <span>
              Permission: <b>{perm === "granted" ? "allowed" : perm === "denied" ? "blocked" : perm === "unsupported" ? "not supported here" : "not asked yet"}</b>
              <br />
              Status: <b>{live.mic === "on" ? `listening (${live.micLabel || "default input"})` : "off"}</b>
            </span>
            {live.mic === "on" ? (
              <button className="btn btn-live" onClick={() => void ctl.stop()}>Turn off</button>
            ) : (
              <button className="btn" onClick={() => void ctl.start()}>
                {perm === "granted" ? "Turn on" : "Ask permission & start"}
              </button>
            )}
          </div>
          {perm === "denied" && (
            <p className="text-xs text-[var(--text-dim)]">
              {platformKind() === "web" ? "Re-enable it from the padlock/site-settings icon in your browser’s address bar." : "Re-enable it in your system’s privacy settings for JamTime."}
            </p>
          )}
          <Toggle checked={settings.micNoiseSuppression} onChange={set("micNoiseSuppression")} label="Browser noise suppression" hint="Off is recommended: echo cancellation and noise suppression distort instruments. Takes effect next time the mic starts." />
        </Section>

        <Section title="Detection" desc="Tune how eagerly JamTime decides you’re practising.">
          <Slider label="Sensitivity" value={settings.sensitivity} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={set("sensitivity")} hint="Higher picks up quiet playing; lower ignores more room noise." />
          <Slider label="Minimum instrument confidence" value={settings.minConfidence} min={0.05} max={0.8} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={set("minConfidence")} hint="Per-instrument overrides live on the Instruments page." />
          <Slider label="Grace period between notes" value={settings.gracePeriodSeconds} min={2} max={20} step={1} format={(v) => `${v}s`} onChange={set("gracePeriodSeconds")} hint="Rests shorter than this keep the clock running." />
          <Toggle checked={settings.ignoreSpeech} onChange={set("ignoreSpeech")} label="Ignore talking" hint="Speech is never counted as practice." />
          <Toggle checked={settings.ignoreLikelyRecordings} onChange={set("ignoreLikelyRecordings")} label="Ignore likely recordings" hint="Skips audio that sounds like produced music or several instruments at once." />
          <Toggle checked={settings.trackUnidentified} onChange={set("trackUnidentified")} label="Count unidentified music" hint="Also track music when no enabled instrument is recognised (logged as “Unidentified”). Off avoids counting background music." />
          <Toggle checked={settings.showModelDebug} onChange={set("showModelDebug")} label="Show raw model labels" hint="Displays YAMNet’s top AudioSet classes in the live view." />
        </Section>

        <Section title="Sessions & streaks">
          <Slider label="Close a session after" value={settings.sessionGapMinutes} min={1} max={60} step={1} format={(v) => `${v} min idle`} onChange={set("sessionGapMinutes")} />
          <Slider label="Heartbeat interval" value={settings.heartbeatIntervalSeconds} min={2} max={30} step={1} format={(v) => `${v}s`} onChange={set("heartbeatIntervalSeconds")} hint="How often a practice heartbeat is written while you play." />
          <Slider label="Streak minimum" value={settings.streakMinMinutes} min={1} max={120} step={1} format={(v) => `${v} min/day`} onChange={set("streakMinMinutes")} />
        </Section>

        <Section title="Privacy" desc={<span className="inline-flex items-start gap-2"><ShieldIcon size={16} className="mt-0.5 shrink-0" />Audio is analysed on-device in ~1-second windows held only in memory. JamTime never records, stores or uploads audio — only “what instrument, how confident, when”. Accounts are optional: signed out, nothing leaves this device; signed in, heartbeats and session summaries sync to your JamTime server (<Link className="underline" to="/account">Account</Link>).</span>}>
          <Slider label="Keep raw heartbeats for" value={settings.heartbeatRetentionDays} min={7} max={365} step={1} format={(v) => `${v} days`} onChange={set("heartbeatRetentionDays")} hint="Sessions and their instrument segments are kept; only the fine-grained heartbeat log is pruned." />
          <button
            className="btn"
            onClick={async () => {
              if (!confirm("Erase all practice history, goals and notes from this device? This cannot be undone.")) return;
              if (live.mic === "on") await ctl.stop();
              await store.eraseAllData();
              invalidate();
              setCounts(await store.counts());
              toast("All practice data erased");
            }}
          >
            Erase all practice data
          </button>
        </Section>

        <Section title="Data & backup" desc={<>Stored in {store.driver.location}.</>}>
          <div className="grid grid-cols-2 gap-2 text-xs text-[var(--text-dim)] sm:grid-cols-3">
            {Object.entries(counts).map(([k, v]) => (
              <div key={k} className="rounded-lg bg-[var(--surface-2)] px-2 py-1.5">
                <b className="num text-[var(--text)]">{v}</b> {k.replace("practice_", "").replace("_", " ")}
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn" onClick={async () => download(`jamtime-backup-${stamp}.json`, JSON.stringify(await store.exportJson()), "application/json")}>
              Export JSON backup
            </button>
            {store.driver.exportBytes && (
              <button className="btn" onClick={async () => download(`jamtime-${stamp}.sqlite`, (await store.driver.exportBytes!()) as BlobPart, "application/x-sqlite3")}>
                Export SQLite database
              </button>
            )}
            <button className="btn" onClick={() => fileRef.current?.click()}>
              Import backup
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try {
                  const r = await store.importJson(JSON.parse(await f.text()));
                  invalidate();
                  setCounts(await store.counts());
                  toast(`Imported ${r.rows} records`, "success");
                } catch (err) {
                  toast(`Import failed: ${err instanceof Error ? err.message : err}`, "error");
                }
              }}
            />
          </div>
          <p className="text-xs text-[var(--text-dim)]">Imports merge by id, so importing the same backup twice is safe. Total recorded: {formatDuration(0)} of audio — always.</p>
        </Section>
      </div>
    </div>
  );
}
