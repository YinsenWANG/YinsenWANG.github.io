import { initEint } from "./eint.mjs";
/* Normal single-contact PEL_MT4D hardware path for the pinned M8 firmware.
 * Input travels through S3C6410 GPIO/VIC and I2C; no app/API calls are injected.
 * EINT15 belongs to the VIC1 external interrupt group (vector 32); original
 * OAL translates line 15 to IRQ 45, then the PEL driver reads 11 reg bytes.
 */
const GPIO_BIT = 1 << 15,
  I2C1 = 0x7f00f000;
const TAP_LEN = 90,
  PERIOD = 15;
export const TOUCH_W = 480,
  TOUCH_H = 720;
export function panelCoords(screenX, screenY) {
  const x = Math.max(0, Math.min(479, Math.round(screenX))),
    y = Math.max(0, Math.min(719, Math.round(screenY)));
  // Inverse of the stock CE calibration/portrait transform, measured from
  // independently observed guest WM_LBUTTONDOWN points across the display.
  return [
    Math.max(0, Math.min(764, Math.round((y - 1) / 0.94))),
    Math.max(0, Math.min(500, Math.round((480 - x) / 0.96))),
  ];
}
export function installTouch(b) {
  const pins = initEint(b, GPIO_BIT);
  const touch = {
    current: null,
    packet: null,
    nextId: 0,
    events: [],
    reads: 0,
  };
  b.touch = touch;
  touch.begin = (x, y) => {
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      x < 0 ||
      y < 0 ||
      x >= TOUCH_W ||
      y >= TOUCH_H ||
      touch.current
    )
      return null;
    const [px, py] = panelCoords(x, y);
    touch.events = [];
    touch.reads = 0;
    touch.current = {
      id: ++touch.nextId,
      x,
      y,
      px,
      py,
      next: b.ticks,
      started: b.ticks,
      done: b.ticks + TAP_LEN,
      missed: 0,
    };
    b.log("HOST-TAP", b.ticks, touch.nextId, x, y, "PEL raw x/y", px, py);
    return touch.current;
  };
  touch.schedule = () => {
    const t = touch.current;
    if (!t || b.ticks < t.next) return;
    // Hardware coalesces an outstanding data-ready interrupt; maintain the latest report.
    const down = b.ticks < t.done;
    const p = new Uint8Array(11),
      v = new DataView(p.buffer);
    p[0] = Number(down);
    v.setUint16(1, t.py * 10, true);
    v.setUint16(3, 7640 - t.px * 10, true);
    touch.packet = p;
    pins.signal(GPIO_BIT, 32);
    if (b.u(0x7f008920) & GPIO_BIT) t.missed++;
    b.log(
      "PEL-IRQ-REPORT",
      b.ticks,
      t.id,
      down ? "DOWN" : "UP",
      Array.from(p, v => v.toString(16).padStart(2, "0")).join("")
    );
    t.next = b.ticks + PERIOD;
    if (!down) {
      touch.current = null;
      t.completed = b.ticks;
    }
  };
  touch.readStart = (chip, off, wr, v) => {
    if (
      !touch.packet ||
      !wr ||
      chip.base !== I2C1 ||
      off !== 4 ||
      (v & 0xe0) !== 0xa0 ||
      (b.u(I2C1 + 12) & 0xfe) !== 0x80
    )
      return;
    // Touch register 0x11 selection is followed by a repeated START rather than STOP.
    chip.adr.set(0x80, 0x11);
    touch.reads++;
    b.log("PEL-I2C-READ", b.ticks, touch.nextId, "address 0x40, register 0x11");
  };
  touch.readData = (base, address, reg) => {
    if (
      base === I2C1 &&
      address === 0x80 &&
      touch.packet &&
      reg >= 0x11 &&
      reg < 0x1c
    )
      return touch.packet[reg - 0x11];
    return null;
  };
  return touch;
}
export function observeTouch(b) {
  // Register before boot so an already translated block cannot skip observation.
  // This hook only reads guest state and does not deliver input.
  for (const pc of [0x40025200]) {
    b.hook(pc, () => {
      const touch = b.touch;
      if (!touch?.nextId) return;
      try {
        const [hwnd, msg, flags, lparam, time, x, y] = b.args(b.rr(0), 7);
        if (msg !== 0x201 && msg !== 0x202) return;
        touch.events.push({ ticks: b.ticks, msg, x, y, hwnd });
        b.log(
          "WINCE-TOUCH-MSG",
          b.ticks,
          touch.nextId,
          msg === 0x201 ? "WM_LBUTTONDOWN" : "WM_LBUTTONUP",
          x,
          y,
          hwnd.toString(16)
        );
      } catch {}
    });
  }
}
