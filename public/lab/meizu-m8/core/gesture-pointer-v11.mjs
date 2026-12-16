// Input is staged until pointerup, not live
// streamed; therefore pointercancel never leaves a contact in the guest.
export function bindGesturePointer(
  screen,
  { ready, begin, send, cancelled = () => {} }
) {
  let active = null;
  screen.style.touchAction = "none";
  function coord(e) {
    const r = screen.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) * screen.width) / r.width);
    const y = Math.floor(((e.clientY - r.top) * screen.height) / r.height);
    return x >= 0 && y >= 0 && x < screen.width && y < screen.height
      ? [x, y]
      : null;
  }
  function cancel(e) {
    if (active?.id !== e.pointerId) return;
    active = null;
    cancelled();
  }
  screen.addEventListener("pointerdown", e => {
    if (!ready() || active || !e.isPrimary || e.button !== 0) return;
    const p = coord(e);
    if (!p) return;
    try {
      screen.setPointerCapture(e.pointerId);
    } catch (_) {
      return;
    }
    active = { id: e.pointerId, points: [p] };
  });
  screen.addEventListener("pointermove", e => {
    if (active?.id !== e.pointerId) return;
    const p = coord(e);
    if (!p || active.points.length >= 96) return cancel(e);
    const prev = active.points.at(-1);
    if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= 3) active.points.push(p);
  });
  screen.addEventListener("pointercancel", cancel);
  screen.addEventListener("lostpointercapture", cancel);
  screen.addEventListener("pointerup", e => {
    const a = active;
    if (a?.id !== e.pointerId) return;
    active = null;
    if (!ready()) return;
    const p = coord(e);
    if (!p) return cancelled();
    if (a.points.at(-1)[0] !== p[0] || a.points.at(-1)[1] !== p[1])
      a.points.push(p);
    begin();
    if (
      a.points.every(
        q => Math.hypot(q[0] - a.points[0][0], q[1] - a.points[0][1]) <= 8
      )
    )
      return send({ mode: "touch", x: p[0], y: p[1] });
    const n = Math.min(a.points.length, 12);
    const path = Array.from(
      { length: n },
      (_, i) => a.points[Math.round((i * (a.points.length - 1)) / (n - 1))]
    );
    send({ mode: "touch-path", path });
  });
}
