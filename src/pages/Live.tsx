import { useEffect, useState } from "react";
import { useApp, useLive } from "../app/AppContext";
import { listInputDevices } from "../audio/capture";
import type { FrameVerdict } from "../audio/engine";
import { formatClock } from "../core/time";
import { InstrumentBadge, InstrumentSelect, PageHeader } from "../ui/components";
import { LiveIcon, LockIcon, MicOffIcon, ShieldIcon } from "../ui/icons";
import { LevelMeter, RingVisualizer } from "../ui/Visualizer";

const VERDICT_TEXT: Record<FrameVerdict, string> = {
  quiet: "Quiet",
  music: "Music",
  sound: "Sound (activity-only mode)",
  speech: "Speech — not counted",
  recording: "Sounds like recorded music — not counted",
  not_music: "Noise — not counted",
};

export default function Live() {
  const { live: ctl, instrumentName, instrumentColor, settings, saveSettings, toast } = useApp();
  const live = useLive();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>("");
  const [fix, setFix] = useState<string | null>(null);
  const on = live.mic === "on";
  const t = live.tracker;
  const e = live.engine;
  const shownInstrument = on ? (t.status === "playing" ? t.instrumentId : e.instrumentId) : null;
  const color = instrumentColor(shownInstrument);

  useEffect(() => {
    if (on) void listInputDevices().then(setDevices);
  }, [on]);

  const headline = !on
    ? live.mic === "starting"
      ? "Opening the microphone…"
      : "Microphone is off"
    : t.status === "playing"
      ? shownInstrument
        ? `Playing ${instrumentName(shownInstrument)}`
        : "Playing (instrument unclear)"
      : t.status === "paused"
        ? "Paused"
        : "Listening…";

  const sub = !on
    ? "JamTime only listens after you press start. Audio is analysed on this device and never saved."
    : t.status === "playing"
      ? "Practice time is counting. Short rests between notes don't stop the clock."
      : VERDICT_TEXT[e.verdict] + (t.status === "paused" ? ` · session continues if you resume within ${settings.sessionGapMinutes} min` : "");

  return (
    <div>
      <PageHeader eyebrow="Live tracking" title="Practice room">
        {on ? (
          <button className="btn btn-live" onClick={() => void ctl.stop()}>
            <MicOffIcon size={16} /> Stop microphone
          </button>
        ) : (
          <button className="btn btn-primary" disabled={live.mic === "starting"} onClick={() => void ctl.start(deviceId || undefined)}>
            <LiveIcon size={16} /> Start listening
          </button>
        )}
      </PageHeader>

      {live.error && (
        <div role="alert" className="mb-4 rounded-2xl border border-[var(--live)] bg-[color-mix(in_oklab,var(--live)_12%,transparent)] p-4 text-sm">
          {live.error}
        </div>
      )}
      {live.degraded && (
        <div className="mb-4 rounded-2xl border border-[var(--line)] p-4 text-sm">
          The instrument model couldn’t load ({live.modelError}). JamTime is running in <b>activity-only mode</b>: it still tracks when you play, but can’t tell instruments apart — lock the instrument below.
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1.25fr_1fr]">
        <section className="card flex flex-col items-center p-6 text-center">
          <div className="relative grid place-items-center">
            <RingVisualizer size={300} color={color} active={on && t.status === "playing"} />
            <div className="absolute inset-0 grid place-items-center">
              <div className="flex flex-col items-center">
                <InstrumentBadge id={shownInstrument} size={92} ring={t.status === "playing"} />
              </div>
            </div>
          </div>
          <h2 className="mt-2 font-display text-3xl font-semibold" data-testid="live-headline">
            {headline}
          </h2>
          <p className="mt-1 max-w-md text-sm text-[var(--text-dim)]">{sub}</p>
          <div className="mt-5 grid w-full max-w-md grid-cols-2 gap-3">
            <div className="rounded-2xl bg-[var(--surface-2)] p-3">
              <div className="label">Session</div>
              <div className="num font-display text-3xl font-semibold text-[var(--accent)]" data-testid="live-timer">
                {formatClock(t.liveSeconds)}
              </div>
            </div>
            <div className="rounded-2xl bg-[var(--surface-2)] p-3">
              <div className="label">Confidence</div>
              <div className="num font-display text-3xl font-semibold" data-testid="live-confidence">
                {on && shownInstrument ? `${Math.round(e.confidence * 100)}%` : "—"}
              </div>
            </div>
          </div>
          {on && (
            <div className="mt-5 w-full max-w-md">
              <LevelMeter levelDb={e.levelDb} thresholdDb={e.thresholdDb} floorDb={e.noiseFloorDb} />
            </div>
          )}
        </section>

        <div className="space-y-4">
          <section className="card p-5">
            <div className="label mb-3">What JamTime hears</div>
            {e.candidates.length && on ? (
              <div className="space-y-2.5">
                {e.candidates.map((c) => (
                  <div key={c.id}>
                    <div className="flex justify-between text-sm">
                      <span className="font-semibold">{instrumentName(c.id)}</span>
                      <span className="num text-[var(--text-dim)]">{Math.round(c.score * 100)}%</span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-[var(--surface-2)]">
                      <div className="h-full rounded-full transition-[width]" style={{ width: `${Math.min(100, c.score * 100)}%`, background: instrumentColor(c.id) }} />
                    </div>
                  </div>
                ))}
                <div className="pt-1 text-xs text-[var(--text-dim)]">
                  music {Math.round(e.music * 100)}% · speech {Math.round(e.speech * 100)}% · model {live.model}
                  {live.inferenceMs > 0 && ` · ${live.inferenceMs.toFixed(0)} ms/inference`}
                </div>
              </div>
            ) : (
              <div className="text-sm text-[var(--text-dim)]">{on ? "Play a few notes…" : "Start listening to see live detection."}</div>
            )}
            {settings.showModelDebug && on && (
              <div className="mt-3 rounded-xl bg-[var(--surface-2)] p-2 font-mono text-[11px] leading-relaxed">
                {e.topLabels.map((l) => (
                  <div key={l.label}>
                    {l.score.toFixed(2)} {l.label}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card p-5">
            <div className="label mb-1">Not right?</div>
            <p className="mb-3 text-sm text-[var(--text-dim)]">Correct the detection — JamTime learns nothing remotely; the fix is applied to your local data.</p>
            <InstrumentSelect value={fix} onChange={setFix} allowAny="Choose instrument…" />
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                className="btn"
                disabled={!fix || !t.sessionId}
                onClick={async () => {
                  await ctl.correctCurrent(fix!);
                  toast(`Current section relabelled as ${instrumentName(fix)}`, "success");
                }}
              >
                Relabel current section
              </button>
              {e.locked ? (
                <button className="btn" onClick={() => void ctl.lockInstrument(null)}>
                  Back to automatic
                </button>
              ) : (
                <button className="btn" disabled={!fix} onClick={() => void ctl.lockInstrument(fix)}>
                  <LockIcon size={14} /> Lock instrument
                </button>
              )}
            </div>
            {e.locked && <div className="mt-2 text-xs font-semibold text-[var(--accent)]">Locked to {instrumentName(e.instrumentId)} — activity is still detected automatically.</div>}
          </section>

          <section className="card p-5">
            <div className="label mb-3">Microphone</div>
            <div className="mb-3 flex items-center gap-2 text-sm">
              <span className={`h-2.5 w-2.5 rounded-full ${on ? "mic-dot-on bg-[var(--live)]" : "bg-[var(--text-dim)]"}`} />
              {on ? `On — ${live.micLabel || "default input"}` : live.mic === "denied" ? "Permission denied" : "Off"}
            </div>
            {devices.length > 1 && (
              <select className="input mb-3" value={deviceId} onChange={(ev) => setDeviceId(ev.target.value)} aria-label="Input device">
                <option value="">Default input</option>
                {devices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || "Microphone"}
                  </option>
                ))}
              </select>
            )}
            <label className="block text-sm font-semibold">
              Sensitivity
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={settings.sensitivity}
                onChange={(ev) => void saveSettings({ sensitivity: Number(ev.target.value) })}
                className="mt-1 w-full"
              />
            </label>
            <div className="flex justify-between text-[10px] text-[var(--text-dim)]">
              <span>noisy room</span>
              <span>quiet instrument</span>
            </div>
            <div className="mt-4 flex items-start gap-2 text-xs text-[var(--text-dim)]">
              <ShieldIcon size={16} className="shrink-0" />
              Audio is processed on this device in one-second windows and discarded immediately. Nothing is recorded or uploaded.
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
