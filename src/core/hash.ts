/**
 * Deterministic heartbeat identity, the JamTime equivalent of Hackatime's
 * `fields_hash`. Two heartbeats with the same user, session, time, instrument,
 * status and source are the same observation, so re-sending a batch after a
 * crash or a retry never double-counts practice time.
 *
 * Uses 64-bit FNV-1a (two 32-bit lanes) so it works synchronously everywhere
 * (WebCrypto's digest is async and absent in some webviews).
 */
export function fnv1a64(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0xcbf29ce4;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c;
    h2 = Math.imul(h2, 0x01000193) ^ (h1 >>> 7);
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}

export interface HashableHeartbeat {
  userId: string;
  sessionId: string;
  time: number;
  instrumentId: string | null;
  status: string;
  source: string;
}

export function heartbeatFieldsHash(hb: HashableHeartbeat): string {
  // Millisecond precision: finer differences are not meaningful observations.
  const t = Math.round(hb.time * 1000);
  return fnv1a64([hb.userId, hb.sessionId, t, hb.instrumentId ?? "~", hb.status, hb.source].join("|"));
}
