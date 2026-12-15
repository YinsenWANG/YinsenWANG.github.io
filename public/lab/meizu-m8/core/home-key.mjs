/* Original M8 V8 schematic KEY4: the short Home contact lowers GPN4 and raises
 * S3C6410 EINT4 (VIC0 group line 1). The stock WinCE power-button driver consumes
 * it and emits its own events. No desktop process/UI functions are called here. */
import { initEint, EINT_MASK } from "./eint.mjs";
export const HOME_DAT = 0x7f008834;
const CON = 0x7f008900,
  HOME_BIT = 1 << 4,
  KEY_INPUTS = 0x23e,
  LINE = 1,
  PRESS_MS = 145;
export function installHome(b) {
  const pins = initEint(b, KEY_INPUTS);
  const h = {
    down: false,
    last: null,
    nextId: 0,
    events: [],
    dat(v) {
      return this.down
        ? ((v | KEY_INPUTS) & ~HOME_BIT) >>> 0
        : (v | KEY_INPUTS) >>> 0;
    },
    edge(down) {
      this.down = down;
      // EINT4 + EINT5 share field [10:8] (CE sets 6, both edges).
      const type = (b.u(CON) >>> 8) & 7;
      const fire =
        type === 6 ||
        type === 4 ||
        (down && (type === 0 || type === 2)) ||
        (!down && (type === 1 || type === 3));
      if (fire) pins.signal(HOME_BIT, LINE);
      b.log(
        "HOME-GPN4",
        b.ticks,
        this.last.id,
        down ? "DOWN" : "UP",
        "trigger",
        type,
        "level",
        down ? 0 : 1,
        "VIC",
        LINE,
        "mask",
        (b.u(EINT_MASK) & HOME_BIT) >>> 4,
        "raised",
        Number(fire)
      );
    },
    begin() {
      if (this.down) return null;
      this.events = [];
      this.last = {
        id: ++this.nextId,
        started: b.ticks,
        releaseAt: b.ticks + PRESS_MS,
        released: null,
      };
      this.edge(true);
      return this.last;
    },
    schedule() {
      if (!this.down || b.ticks < this.last.releaseAt) return;
      this.edge(false);
      this.last.released = b.ticks;
    },
  };
  b.homeKey = h;
  return h;
}
export function observeHome(b) {
  // Read-only trace of the stock smdk6410_PwrBtn.dll event thunk.
  b.hook(0xc11438cc, () => {
    const h = b.homeKey;
    if (!h?.last || b.ticks > h.last.started + 8000) return;
    if (b.rr(14) >>> 16 !== 0xc114) return;
    const vk = b.rr(0) & 255,
      flags = b.rr(2) >>> 0;
    h.events.push({ ticks: b.ticks, vk, flags });
    b.log(
      "HOME-GUEST-KEY",
      b.ticks,
      h.last.id,
      vk.toString(16),
      flags.toString(16)
    );
  });
}
