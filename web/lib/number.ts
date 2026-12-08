/** One abbreviation for every panel and chart: 78.70B, 1.5M, 1.5k, 12k, 950. */
export function compactNumber(value: number): string {
  const sign = value < 0 ? "-" : "";
  const v = Math.abs(value);
  if (v >= 1e9) return `${sign}${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${sign}${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${sign}${(v / 1e3).toFixed(v < 1e4 ? 1 : 0)}k`;
  return `${sign}${Math.round(v)}`;
}
