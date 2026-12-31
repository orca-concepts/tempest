// Phase 85d: the eight approach colours, by the stored `color` index (0–7). Chosen by
// calculation (not by eye): every pair stays apart for the three kinds of colour
// blindness (smallest Oklab distance 10.4, ×100) and each has a contrast of at least 3
// to the warm off-white background. The first ones are the furthest apart, because most
// pages have three or four. Do not swap one without the calculation. The vote colours in
// open communities (VoteSetBar) are separate and unchanged.
export const APPROACH_COLORS = [
  '#00690F',
  '#E14BFF',
  '#2D96A5',
  '#874BB4',
  '#780F4B',
  '#A5872D',
  '#2D1EA5',
  '#C32D5A',
];

// A safe lookup: an out-of-range index falls back to the first colour.
export function approachColor(i) {
  const n = Number(i);
  return APPROACH_COLORS[(Number.isFinite(n) ? ((n % 8) + 8) % 8 : 0)] || APPROACH_COLORS[0];
}
