import { useEffect, useMemo, useState } from "react";
import { dailyBreakdown, totalsByInstrument, type DailyBreakdown } from "../core/stats";
import type { SessionSegment, SessionWithSegments } from "../core/types";
import { useApp } from "./AppContext";

/** All segments (the input to every statistic), reloaded when data changes. */
export function useSegments(): { segments: SessionSegment[]; breakdown: DailyBreakdown; byInstrument: Map<string | null, number>; loading: boolean } {
  const { store, dataVersion } = useApp();
  const [segments, setSegments] = useState<SessionSegment[] | null>(null);
  useEffect(() => {
    let alive = true;
    void store.allSegments().then((s) => alive && setSegments(s));
    return () => {
      alive = false;
    };
  }, [store, dataVersion]);
  return useMemo(() => {
    const segs = segments ?? [];
    return { segments: segs, breakdown: dailyBreakdown(segs), byInstrument: totalsByInstrument(segs), loading: segments === null };
  }, [segments]);
}

export function useRecentSessions(limit = 6): SessionWithSegments[] {
  const { store, dataVersion } = useApp();
  const [rows, setRows] = useState<SessionWithSegments[]>([]);
  useEffect(() => {
    let alive = true;
    void store.listSessions({ limit, includeActive: true }).then((r) => alive && setRows(r));
    return () => {
      alive = false;
    };
  }, [store, dataVersion, limit]);
  return rows;
}

/** Re-render every `ms` (for live clocks). */
export function useTicker(ms: number, enabled = true): number {
  const [t, setT] = useState(Date.now());
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => setT(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms, enabled]);
  return t;
}
