import { useState } from "react";
import { useApp } from "../app/AppContext";
import { goalProgress, type DailyBreakdown } from "../core/stats";
import { formatDuration } from "../core/time";
import type { GoalPeriod } from "../core/types";
import { Field, InstrumentSelect, Modal, ProgressRing } from "./components";

const PERIOD_LABEL: Record<GoalPeriod, string> = { day: "Daily", week: "Weekly", month: "Monthly" };

export function GoalsList({ breakdown }: { breakdown: DailyBreakdown }) {
  const { goals, settings, instrumentName, instrumentColor } = useApp();
  const now = Date.now() / 1000;
  const active = goals.filter((g) => g.active);
  if (!active.length) return <div className="text-sm text-[var(--text-dim)]">No goals yet — set one to keep yourself honest.</div>;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {active.map((g) => {
        const p = goalProgress(g, breakdown, now, settings.weekStart);
        return (
          <div key={g.id} className="flex items-center gap-3 rounded-2xl bg-[var(--surface-2)] p-3">
            <ProgressRing ratio={p.ratio} size={54} stroke={6} color={g.instrumentId ? instrumentColor(g.instrumentId) : undefined}>
              {Math.min(999, Math.round(p.ratio * 100))}%
            </ProgressRing>
            <div className="min-w-0">
              <div className="text-sm font-semibold">
                {PERIOD_LABEL[g.period]} · {g.instrumentId ? instrumentName(g.instrumentId) : "any instrument"}
              </div>
              <div className="num text-xs text-[var(--text-dim)]">
                {formatDuration(p.doneSeconds)} of {formatDuration(g.targetSeconds)} {p.complete && "· done ✓"}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function GoalsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { goals, store, reloadGoals, toast, instrumentName } = useApp();
  const [period, setPeriod] = useState<GoalPeriod>("day");
  const [minutes, setMinutes] = useState(30);
  const [instrumentId, setInstrumentId] = useState<string | null>(null);

  const add = async () => {
    try {
      await store.createGoal({ period, targetSeconds: Math.round(minutes * 60), instrumentId });
      await reloadGoals();
      toast("Goal added", "success");
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Practice goals">
      <div className="space-y-2">
        {goals.map((g) => (
          <div key={g.id} className="flex items-center justify-between gap-2 rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm">
            <span>
              <b>{PERIOD_LABEL[g.period]}</b> · {formatDuration(g.targetSeconds)} · {g.instrumentId ? instrumentName(g.instrumentId) : "any instrument"}
            </span>
            <span className="flex gap-1">
              <button
                className="btn btn-ghost !px-2 !py-1 text-xs"
                onClick={async () => {
                  await store.updateGoal(g.id, { active: !g.active });
                  await reloadGoals();
                }}
              >
                {g.active ? "Pause" : "Resume"}
              </button>
              <button
                className="btn btn-ghost !px-2 !py-1 text-xs"
                onClick={async () => {
                  await store.deleteGoal(g.id);
                  await reloadGoals();
                }}
              >
                Delete
              </button>
            </span>
          </div>
        ))}
        {!goals.length && <div className="text-sm text-[var(--text-dim)]">No goals yet.</div>}
      </div>
      <div className="staff my-5" />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Period">
          <select className="input" value={period} onChange={(e) => setPeriod(e.target.value as GoalPeriod)}>
            <option value="day">Every day</option>
            <option value="week">Every week</option>
            <option value="month">Every month</option>
          </select>
        </Field>
        <Field label="Minutes">
          <input className="input" type="number" min={1} step={5} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
        </Field>
        <Field label="Instrument">
          <InstrumentSelect value={instrumentId} onChange={setInstrumentId} allowAny="Any instrument" />
        </Field>
      </div>
      <div className="mt-4 flex justify-end">
        <button className="btn btn-primary" onClick={add}>
          Add goal
        </button>
      </div>
    </Modal>
  );
}
