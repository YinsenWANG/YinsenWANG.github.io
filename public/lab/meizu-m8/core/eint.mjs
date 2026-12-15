/* S3C6410 external-interrupt latch shared by the emulated touch panel and Home key.
 * The generic boot-compatible MMIO model is unchanged until a device uses this. */
export const EINT_MASK = 0x7f008920,
  EINT_PEND = 0x7f008924;
export function initEint(b, knownPins) {
  if (!b.eint) {
    b.eint = {
      pending: b.u(EINT_PEND),
      sync() {
        b.reg.set(EINT_PEND, this.pending >>> 0);
      },
      signal(bit, line) {
        this.pending |= bit;
        this.sync();
        if (!(b.u(EINT_MASK) & bit)) b.request(line);
      },
      write(wr, a, v) {
        if (!wr || a !== EINT_PEND) return;
        this.pending &= ~v;
        this.sync();
      },
    };
  }
  // Prior generic MMIO echo of W1C writes is not a pending edge on these pins.
  b.eint.pending &= ~knownPins;
  b.eint.sync();
  return b.eint;
}
