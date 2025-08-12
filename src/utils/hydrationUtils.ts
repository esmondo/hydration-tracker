/**
 * Utility functions for hydration tracking calculations
 */

/**
 * Clamps a value between 0 and 1
 */
export function clamp01(v: number) {
  return Math.max(0, Math.min(1, v));
}

/**
 * Applies box smoothing to an array of numbers
 */
export function boxSmooth(arr: number[], k = 5): number[] {
  const out = new Array(arr.length).fill(0);
  for (let i = 0; i < arr.length; i++) {
    let s = 0, cnt = 0;
    for (let j = -k; j <= k; j++) {
      const idx = i + j;
      if (idx >= 0 && idx < arr.length) { s += arr[idx]; cnt++; }
    }
    out[i] = s / (cnt || 1);
  }
  return out;
}

/**
 * Finds the index of the strongest edge in a series
 */
export function strongestEdgeIndex(series: number[]): number {
  let maxGrad = -Infinity, maxIdx = -1;
  for (let i = 1; i < series.length; i++) {
    const g = Math.abs(series[i] - series[i - 1]);
    if (g > maxGrad) { maxGrad = g; maxIdx = i; }
  }
  return maxIdx; // -1 if not found
}

/**
 * Calculates fill percentage from level position
 */
export function fillPctFromLevel(levelY: number, top: number, bottom: number): number {
  if (bottom <= top) return 0;
  const pct = 1 - (levelY - top) / (bottom - top); // top=100%, bottom=0%
  return clamp01(pct);
}

/**
 * Computes intake delta with refill detection
 */
export function computeIntakeDelta(
  lastPct: number | null,
  currentPct: number,
  bottleMl: number,
  eps = 0.03
): { addMl: number; newBaseline: number } {
  if (lastPct === null) return { addMl: 0, newBaseline: currentPct };
  const down = lastPct - currentPct; // positive if drank
  const up = currentPct - lastPct;   // positive if refilled

  if (down > eps) {
    const addMl = Math.round(down * bottleMl);
    return { addMl, newBaseline: currentPct };
  }
  if (up > eps) {
    // refill; do not add intake, reset baseline up
    return { addMl: 0, newBaseline: currentPct };
  }
  // within noise; keep baseline
  return { addMl: 0, newBaseline: lastPct };
}

/**
 * Generates a date key in YYYY-MM-DD format for the current day
 */
export function todayKey(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}