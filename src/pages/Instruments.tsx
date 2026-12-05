import { useMemo, useState } from "react";
import { useApp } from "../app/AppContext";
import { useSegments } from "../app/useStats";
import { CUSTOM_COLORS, MODEL_INSTRUMENT_LABELS } from "../core/instruments";
import { formatDuration } from "../core/time";
import type { Instrument, InstrumentFamily } from "../core/types";
import { Field, InstrumentBadge, Modal, PageHeader, Toggle } from "../ui/components";
import { PlusIcon } from "../ui/icons";

export default function Instruments() {
  const { instruments, store, reloadInstruments, toast, settings } = useApp();
  const { segments } = useSegments();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Instrument | null>(null);

  const stats = useMemo(() => {
    const m = new Map<string, { total: number; segments: number; last: number }>();
    for (const s of segments) {
      if (!s.instrumentId) continue;
      const v = m.get(s.instrumentId) ?? { total: 0, segments: 0, last: 0 };
      v.total += s.durationSeconds;
      v.segments += 1;
      v.last = Math.max(v.last, s.endedAt);
      m.set(s.instrumentId, v);
    }
    return m;
  }, [segments]);

  const update = async (id: string, patch: Partial<Instrument>) => {
    try {
      await store.updateInstrument(id, patch);
      await reloadInstruments();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  return (
    <div>
      <PageHeader eyebrow="Instruments" title="Your ensemble">
        <button className="btn btn-primary" onClick={() => setAdding(true)}>
          <PlusIcon size={16} /> Custom instrument
        </button>
      </PageHeader>
      <p className="-mt-3 mb-5 max-w-2xl text-sm text-[var(--text-dim)]">
        Only enabled instruments can be detected. Disable the ones you don’t play — it makes detection more accurate and keeps background music from being counted.
      </p>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {instruments.map((i) => {
          const st = stats.get(i.id);
          return (
            <section key={i.id} className={`card p-5 transition-opacity ${i.enabled ? "" : "opacity-60"}`}>
              <div className="flex items-start gap-3">
                <InstrumentBadge id={i.id} size={48} />
                <div className="min-w-0 flex-1">
                  <div className="font-display text-xl font-semibold">{i.name}</div>
                  <div className="text-xs capitalize text-[var(--text-dim)]">
                    {i.family}
                    {!i.isBuiltin && " · custom"}
                  </div>
                </div>
                <Toggle checked={i.enabled} onChange={(v) => void update(i.id, { enabled: v })} label="" ariaLabel={`Detect ${i.name}`} />
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-[var(--surface-2)] p-2">
                  <div className="num font-display text-lg font-semibold">{formatDuration(st?.total ?? 0)}</div>
                  <div className="text-[10px] text-[var(--text-dim)]">total</div>
                </div>
                <div className="rounded-xl bg-[var(--surface-2)] p-2">
                  <div className="num font-display text-lg font-semibold">{st?.segments ?? 0}</div>
                  <div className="text-[10px] text-[var(--text-dim)]">stretches</div>
                </div>
                <div className="rounded-xl bg-[var(--surface-2)] p-2">
                  <div className="font-display text-sm font-semibold leading-7">{st ? new Date(st.last * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—"}</div>
                  <div className="text-[10px] text-[var(--text-dim)]">last played</div>
                </div>
              </div>
              <div className="mt-4">
                <div className="flex justify-between text-xs font-semibold">
                  <span>Detection threshold</span>
                  <span className="num text-[var(--text-dim)]">
                    {i.minConfidence == null ? `default (${Math.round(settings.minConfidence * 100)}%)` : `${Math.round(i.minConfidence * 100)}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={0.9}
                  step={0.05}
                  aria-label={`${i.name} detection threshold`}
                  value={i.minConfidence ?? settings.minConfidence}
                  onChange={(e) => void update(i.id, { minConfidence: Number(e.target.value) })}
                  className="w-full"
                />
                <div className="flex justify-between text-[10px] text-[var(--text-dim)]">
                  <span>catch more</span>
                  {i.minConfidence != null && (
                    <button className="font-semibold text-[var(--accent)]" onClick={() => void update(i.id, { minConfidence: null })}>
                      reset
                    </button>
                  )}
                  <span>fewer false alarms</span>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1">
                {i.modelLabels.map((l) => (
                  <span key={l} className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-[10px] text-[var(--text-dim)]">
                    {l}
                  </span>
                ))}
              </div>
              {!i.isBuiltin && (
                <div className="mt-3 flex gap-2">
                  <button className="btn !px-3 !py-1 text-xs" onClick={() => setEditing(i)}>
                    Edit
                  </button>
                  <button
                    className="btn !px-3 !py-1 text-xs"
                    onClick={async () => {
                      if (!confirm(`Remove ${i.name}? Past sessions keep their time.`)) return;
                      await store.deleteInstrument(i.id);
                      await reloadInstruments();
                    }}
                  >
                    Remove
                  </button>
                </div>
              )}
            </section>
          );
        })}
      </div>
      {(adding || editing) && <InstrumentForm initial={editing} onClose={() => { setAdding(false); setEditing(null); }} />}
    </div>
  );
}

function InstrumentForm({ initial, onClose }: { initial: Instrument | null; onClose: () => void }) {
  const { store, reloadInstruments, toast, instruments } = useApp();
  const [name, setName] = useState(initial?.name ?? "");
  const [family, setFamily] = useState<InstrumentFamily>(initial?.family ?? "other");
  const [color, setColor] = useState(initial?.color ?? CUSTOM_COLORS[instruments.length % CUSTOM_COLORS.length]);
  const [labels, setLabels] = useState<string[]>(initial?.modelLabels ?? []);
  const [q, setQ] = useState("");
  const options = MODEL_INSTRUMENT_LABELS.filter((l) => l.toLowerCase().includes(q.toLowerCase()));
  return (
    <Modal open onClose={onClose} title={initial ? `Edit ${initial.name}` : "Add a custom instrument"}>
      <p className="mb-4 text-sm text-[var(--text-dim)]">
        JamTime’s on-device model knows ~75 instrument sounds. Map your instrument to the closest ones (e.g. Ukulele, Harmonica, Clarinet).
      </p>
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <Field label="Name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Clarinet" />
        </Field>
        <Field label="Family">
          <select className="input" value={family} onChange={(e) => setFamily(e.target.value as InstrumentFamily)}>
            {["keyboard", "woodwind", "brass", "strings", "percussion", "other"].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </Field>
        <Field label="Colour">
          <input className="input !h-[38px] !w-16 !p-1" type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        </Field>
      </div>
      <div className="mt-4">
        <div className="mb-1 text-sm font-semibold">Model sounds ({labels.length} selected)</div>
        <input className="input mb-2" placeholder="Search sounds…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
          {options.map((l) => {
            const on = labels.includes(l);
            return (
              <button
                key={l}
                onClick={() => setLabels((ls) => (on ? ls.filter((x) => x !== l) : [...ls, l]))}
                className={`rounded-full border px-2.5 py-1 text-xs ${on ? "border-transparent bg-[var(--accent)] font-semibold text-[var(--color-ink-900)]" : "border-[var(--line)]"}`}
              >
                {l}
              </button>
            );
          })}
        </div>
      </div>
      <div className="mt-5 flex justify-end">
        <button
          className="btn btn-primary"
          disabled={!name.trim() || labels.length === 0}
          onClick={async () => {
            try {
              if (initial) await store.updateInstrument(initial.id, { name, color, modelLabels: labels });
              else await store.createInstrument({ name, family, color, modelLabels: labels });
              await reloadInstruments();
              toast(initial ? "Instrument updated" : `${name} added`, "success");
              onClose();
            } catch (e) {
              toast(e instanceof Error ? e.message : String(e), "error");
            }
          }}
        >
          {initial ? "Save" : "Add instrument"}
        </button>
      </div>
    </Modal>
  );
}
