import { panelCoords, TOUCH_W, TOUCH_H } from "./touch.mjs";
// Replay one continuous contact on the stock GPIO/I2C path.
export async function replayGesture(board, touch, path, advance) {
  if (
    !Array.isArray(path) ||
    path.length < 2 ||
    path.length > 12 ||
    !path.every(
      p =>
        Array.isArray(p) &&
        p.length === 2 &&
        Number.isInteger(p[0]) &&
        Number.isInteger(p[1]) &&
        p[0] >= 0 &&
        p[0] < TOUCH_W &&
        p[1] >= 0 &&
        p[1] < TOUCH_H
    )
  )
    throw Error("Invalid gesture path");
  const t = touch.begin(...path[0]);
  if (!t) throw Error("Existing guest contact");
  const span = 60;
  // Bounded hold ensures eventual release even if a segment throws early.
  t.done = board.ticks + span * (path.length + 1);
  try {
    for (const [x, y] of path) {
      const [px, py] = panelCoords(x, y);
      Object.assign(t, { x, y, px, py });
      await advance(board.ticks + span);
    }
  } finally {
    t.done = board.ticks;
    if (board.running) await advance(board.ticks + 200);
  }
  if (touch.current) throw Error("Guest contact did not release");
  await advance(board.ticks + 1600);
  return {
    id: t.id,
    started: t.started,
    released: t.completed,
    positions: path.length,
    reads: touch.reads,
    events: touch.events,
    pending: !!touch.current,
  };
}
