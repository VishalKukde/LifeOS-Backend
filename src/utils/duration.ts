const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** Parses durations such as "15m", "7d" into milliseconds. */
export function parseDurationMs(value: string): number {
  const match = /^(\d+)\s*([smhd])$/.exec(value.trim());
  const amount = match?.[1];
  const unit = match?.[2];
  if (!amount || !unit) throw new Error(`Invalid duration: "${value}" (use e.g. 15m, 7d)`);
  return Number(amount) * (UNIT_MS[unit] ?? 0);
}
