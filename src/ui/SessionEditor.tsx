import { useEffect, useState } from "react";
import { useApp } from "../app/AppContext";
import { formatDuration } from "../core/time";
import type { SessionWithSegments } from "../core/types";
import type { SegmentEdit } from "../db/store";
import { Field, InstrumentSelect, Modal, SegmentTimeline } from "./components";

/** datetime-local value <-> epoch seconds (local time). */
export const toLocalInput = (ts: number) => {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
export const fromLocalInput = (v: string) => new Date(v).getTime() / 1000;

interface Draft extends SegmentEdit {
  key: string;
  minutes: number;
}

export function SessionDetail({ sessionId, onClose }: { sessionId: string | null; onClose: () => void }) {
  const { store, invalidate, toast, instrumentName, instrumentColor, live } = useApp();
  const [session, setSession] = useState<SessionWithSegments | null>(null);
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [note, setNote] = useState("");

  const load = async () => {
    if (!sessionId) return;
    const s = await store.getSession(sessionId);
    setSession(s);
    setDrafts(
      (s?.segments ?? []).map((g) => ({
        key: g.id,
        id: g.id,
        instrumentId: g.instrumentId,
        startedAt: g.startedAt,
        endedAt: g.endedAt,
        durationSeconds: g.durationSeconds,
        minutes: Math.round((g.durationSeconds / 60) * 10) / 10,
      })),
    );
  };
  useEffect(() => {
    setEditing(false);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  if (!sessionId) return null;
  const isLive = session?.status === "active";

  const save = async () => {
    try {
      await store.updateSessionSegments(
        sessionId,
        drafts.map((d) => {
          const span = d.endedAt - d.startedAt;
          const secs = Math.round(d.minutes * 60);
          // If the user only edited minutes, keep the span consistent with it.
          const endedAt = secs > span ? d.startedAt + secs : d.endedAt;
          return { id: d.id, instrumentId: d.instrumentId, startedAt: d.startedAt, endedAt, durationSeconds: secs };
        }),
      );
      toast("Session updated", "success");
      setEditing(false);
      invalidate();
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  const setDraft = (key: string, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d) => (d.key === key ? { ...d, ...patch } : d)));

  return (
    <Modal open onClose={onClose} title={session ? new Date(session.startedAt * 1000).toLocaleString(undefined, { weekday: "long", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "Session"} wide>
      {!session ? (
        <div className="text-sm text-[var(--text-dim)]">Session not found.</div>
      ) : (
        <div>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <div className="label">Practised</div>
              <div className="num font-display text-4xl font-semibold text-[var(--accent)]">{formatDuration(session.durationSeconds, { seconds: true })}</div>
              <div className="mt-1 text-xs text-[var(--text-dim)]">
                {new Date(session.startedAt * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} –{" "}
                {new Date(session.endedAt * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} ·{" "}
                {session.source === "auto" ? "detected automatically" : session.source === "manual" ? "added manually" : "auto-detected, corrected by you"}
                {session.avgConfidence != null && ` · avg confidence ${Math.round(session.avgConfidence * 100)}%`} · {session.platform}
              </div>
            </div>
            {!isLive && !editing && (
              <div className="flex gap-2">
                <button className="btn" onClick={() => setEditing(true)}>
                  Edit
                </button>
                <button
                  className="btn"
                  onClick={async () => {
                    if (!confirm("Delete this session? Its time will be removed from your statistics.")) return;
                    await store.deleteSession(session.id);
                    invalidate();
                    toast("Session deleted");
                    onClose();
                  }}
                >
                  Delete
                </button>
              </div>
            )}
          </div>
          {isLive && <div className="mt-3 rounded-xl bg-[var(--surface-2)] p-3 text-sm">This session is still being recorded. Stop the microphone (or wait for it to close) before editing.{" "}
            <button className="font-semibold text-[var(--accent)]" onClick={() => void live.stop()}>Stop now</button></div>}

          <div className="mt-5">
            <SegmentTimeline segments={session.segments} height={14} />
          </div>

          <div className="mt-5 space-y-2">
            {(editing ? drafts : session.segments.map((g) => ({ ...g, key: g.id, minutes: g.durationSeconds / 60 }))).map((d) => (
              <div key={d.key} className="grid items-center gap-2 rounded-xl bg-[var(--surface-2)] p-3 sm:grid-cols-[1.2fr_1fr_1fr_0.7fr_auto]">
                {editing ? (
                  <>
                    <InstrumentSelect value={d.instrumentId} onChange={(v) => setDraft(d.key, { instrumentId: v })} allowUnknown includeDisabled />
                    <input className="input" type="datetime-local" aria-label="Start" value={toLocalInput(d.startedAt)} onChange={(e) => setDraft(d.key, { startedAt: fromLocalInput(e.target.value) })} />
                    <input className="input" type="datetime-local" aria-label="End" value={toLocalInput(d.endedAt)} onChange={(e) => setDraft(d.key, { endedAt: fromLocalInput(e.target.value) })} />
                    <input className="input" type="number" min={0.1} step={0.5} aria-label="Minutes practised" value={(d as Draft).minutes} onChange={(e) => setDraft(d.key, { minutes: Number(e.target.value) })} />
                    <button className="btn btn-ghost !px-2 !py-1 text-xs" disabled={drafts.length < 2} onClick={() => setDrafts((ds) => ds.filter((x) => x.key !== d.key))}>
                      Remove
                    </button>
                  </>
                ) : (
                  <>
                    <div className="flex items-center gap-2 font-semibold">
                      <span className="h-3 w-3 rounded-full" style={{ background: instrumentColor(d.instrumentId) }} />
                      {instrumentName(d.instrumentId)}
                    </div>
                    <div className="text-sm text-[var(--text-dim)]">{new Date(d.startedAt * 1000).toLocaleTimeString()}</div>
                    <div className="text-sm text-[var(--text-dim)]">{new Date(d.endedAt * 1000).toLocaleTimeString()}</div>
                    <div className="num text-sm font-semibold">{formatDuration(d.durationSeconds, { seconds: true })}</div>
                    <div className="text-xs text-[var(--text-dim)]">{"source" in d ? String(d.source) : ""}</div>
                  </>
                )}
              </div>
            ))}
          </div>
          {editing && (
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn" onClick={() => { setEditing(false); void load(); }}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={save}>
                Save changes
              </button>
            </div>
          )}

          <div className="staff my-6" />
          <div className="label mb-2">Notes</div>
          <div className="space-y-2">
            {session.notes.map((n) => (
              <div key={n.id} className="flex items-start justify-between gap-3 rounded-xl bg-[var(--surface-2)] p-3 text-sm">
                <p className="whitespace-pre-wrap">{n.body}</p>
                <button className="text-xs text-[var(--text-dim)]" onClick={async () => { await store.deleteNote(n.id); await load(); }}>
                  delete
                </button>
              </div>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <textarea className="input min-h-[44px]" placeholder="What did you work on? (scales, tricky bars, tempo…)" value={note} onChange={(e) => setNote(e.target.value)} />
            <button
              className="btn self-end"
              disabled={!note.trim()}
              onClick={async () => {
                try {
                  await store.addNote(session.id, note);
                  setNote("");
                  await load();
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e), "error");
                }
              }}
            >
              Add
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

export function ManualSessionModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { store, invalidate, toast, instruments } = useApp();
  const [instrumentId, setInstrumentId] = useState<string | null>(instruments.find((i) => i.enabled)?.id ?? null);
  const [start, setStart] = useState(() => toLocalInput(Date.now() / 1000 - 3600));
  const [minutes, setMinutes] = useState(30);
  const [note, setNote] = useState("");
  return (
    <Modal open={open} onClose={onClose} title="Add a session">
      <p className="mb-4 text-sm text-[var(--text-dim)]">Practised away from your device? Log it here — it counts toward goals and streaks like any other session.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Instrument">
          <InstrumentSelect value={instrumentId} onChange={setInstrumentId} />
        </Field>
        <Field label="Started">
          <input className="input" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Field label="Minutes">
          <input className="input" type="number" min={1} max={720} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
        </Field>
        <Field label="Note (optional)">
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <div className="mt-5 flex justify-end">
        <button
          className="btn btn-primary"
          disabled={!instrumentId}
          onClick={async () => {
            try {
              await store.addManualSession({ instrumentId: instrumentId!, startedAt: fromLocalInput(start), durationSeconds: Math.round(minutes * 60), note });
              invalidate();
              toast("Session added", "success");
              onClose();
            } catch (e) {
              toast(e instanceof Error ? e.message : String(e), "error");
            }
          }}
        >
          Add session
        </button>
      </div>
    </Modal>
  );
}
