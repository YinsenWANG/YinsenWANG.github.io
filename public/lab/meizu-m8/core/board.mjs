/* eslint-disable no-console -- Emulator diagnostic sink for standalone execution. */
import { HOME_DAT } from "./home-key.mjs";
import {
  initDevices,
  sdhci,
  serialIO,
  g2d,
  makeModem,
  createIIC,
} from "./devices.mjs";
const DRAM = 0x50000000,
  RAM_SIZE = 0x10000000;
export const ROM_SHA =
  "1861e78c809e4d1f7c425c3df3323b182bef0bc213932921550d2861afc70702";
const UTF16 = new TextDecoder("utf-16le"),
  UART = new TextDecoder("gb18030");
export const hex = (...a) =>
  a.map(x => (x >>> 0).toString(16).padStart(8, "0")).join(" ");
const clamp8 = x => x & 255;
export async function verifyRom(raw) {
  if (raw.byteLength !== 112454935)
    throw new Error(
      "Requires original Meizu M8 0.9.9.23 xip.bin (112,454,935 bytes)"
    );
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
  const sha = Array.from(d, v => v.toString(16).padStart(2, "0")).join("");
  if (sha !== ROM_SHA)
    throw new Error("ROM SHA-256 mismatch; only 0.9.9.23 is supported");
  return sha;
}
// A small subset of registers are board-dependent. The backing pages default to zero.
class IOBytes {
  constructor() {
    this.pages = new Map();
  }
  page(a, create) {
    const p = (a & ~0xfff) >>> 0;
    let b = this.pages.get(p);
    if (!b && create) {
      b = new DataView(new ArrayBuffer(4096));
      this.pages.set(p, b);
    }
    return b;
  }
  get(a, n) {
    const b = this.page(a, false),
      p = a & 4095;
    if (!b) return 0;
    if (n === 4) return b.getUint32(p, true);
    if (n === 2) return b.getUint16(p, true);
    return b.getUint8(p);
  }
  put(a, v, n) {
    const b = this.page(a, true),
      p = a & 4095;
    if (n === 4) b.setUint32(p, v, true);
    else if (n === 2) b.setUint16(p, v, true);
    else b.setUint8(p, v);
  }
}
export class M8Board {
  constructor(
    m,
    {
      log = console.log,
      ticklen = 125000,
      vperiod = 16,
      trace = false,
      sample = 250,
      frame,
    } = {}
  ) {
    this.m = m;
    m.board = this;
    this.log = log;
    this.ticklen = ticklen;
    this.vperiod = vperiod;
    this.ticks = 0;
    this.trace = trace;
    this.sample = sample;
    this.frameSink = frame;
    this.lastSamples = new Map();
    this.lastSampleTick = -1;
    this.b = new IOBytes();
    this.reg = new Map(
      Object.entries({
        [0x7c000010]: 0x80000000,
        [0x70100070]: 0xec,
        [0x70100080]: 0x34,
        [0x701001f0]: 0,
        [0x70100090]: 0x400,
        [0x70100020]: 0,
        [0x7e005070]: 0x00,
        [0x7e005074]: 0x30,
        [0x7e005078]: 0x09,
        [0x7e00507c]: 0x15,
        [0x7e005080]: 0x03,
        [0x7e005084]: 0x12,
        [0x7e005088]: 0x24,
        [0x2303c000]: 0xec,
        [0x2303c004]: 0x34,
        [0x2303c008]: 0,
        [0x2303c00c]: 1024,
        [0x2303c010]: 256,
        [0x2303c014]: 0x201,
        [0x2303c904]: 0x8080,
      }).map(([k, v]) => [+k, v])
    );
    this.com = [];
    this.pending = new Set();
    this.vicmask = [0, 0];
    this.mm = new Map();
    this.hooks = [];
    this.iic = new Map([
      [0x7f004000, createIIC(this, 0x7f004000, 50)],
      [0x7f00f000, createIIC(this, 0x7f00f000, 5)],
    ]);
    this.modem = makeModem(this);
    this.counts = new Map();
    this.shell = 0;
    this.shellUIReady = false;
    this.recentIO = [];
    this.running = false;
    this.lastError = null;
    this.idlePC = 0x8010ea0c;
    this.limit = 700000;
  }
  error(e, ctx) {
    if (e) throw new Error(`${ctx}: uc_err ${e}`);
  }
  init(raw) {
    this.error(this.m._m8_init(RAM_SIZE, this.ticklen), "ARM1176 init");
    this.error(this.m._m8_map_mmio(0x20000000, 0x04000000), "OneNAND window");
    this.error(
      this.m._m8_map_mmio(0x70000000, 0x10000000),
      "S3C6410 mapped peripherals"
    );
    this.bootFromRaw(raw);
    initDevices(this);
    this.log(
      "ENGINE CASE",
      "ARM1176 Wasm32 TCI, original B000FF ROM, no snapshot",
      hex(this.pc)
    );
    this.running = true;
  }
  bootFromRaw(raw) {
    const d = new DataView(raw.buffer, raw.byteOffset, raw.byteLength),
      ram = this.ram();
    if (new TextDecoder().decode(raw.subarray(0, 7)) !== "B000FF\n")
      throw new Error("Not a B000FF ROM");
    let p = 15,
      n = 0;
    while (p + 12 <= d.byteLength) {
      const v = d.getUint32(p, true),
        s = d.getUint32(p + 4, true),
        sum = d.getUint32(p + 8, true);
      p += 12;
      if (v === 0 && sum === 0) {
        if (n !== 400 || s !== 0x8010e294)
          throw new Error("Unexpected M8 XIP record count/entry");
        this.pc = s - 0x30000000;
        this.log(
          "ROM records",
          n,
          "passed all checksums; entry",
          hex(s),
          "physical",
          hex(this.pc)
        );
        return;
      }
      const off = v - 0x80000000,
        end = p + s;
      if (!s || end > d.byteLength || off < 0 || off + s > ram.length)
        throw new Error("Bad XIP record " + n);
      let val = 0;
      for (let i = p; i < end; i++) val = (val + raw[i]) >>> 0;
      if (val !== sum) throw new Error("XIP record checksum " + n);
      ram.set(raw.subarray(p, end), off);
      p = end;
      n++;
    }
    throw new Error("XIP entry not found");
  }
  ram() {
    return new Uint8Array(
      this.m.HEAPU8.buffer,
      this.m._m8_ram() >>> 0,
      RAM_SIZE
    );
  }
  rr(i) {
    return this.m._m8_rd(i) >>> 0;
  }
  wr(i, x) {
    return this.m._m8_wr(i, x >>> 0);
  }
  cpr(n, m = 0, o = 0) {
    return this.m._m8_cp(n, m, 0, o) >>> 0;
  }
  u(a, n = 4) {
    if (a >= DRAM && a + n <= DRAM + RAM_SIZE) {
      const b = new DataView(
        this.m.HEAPU8.buffer,
        (this.m._m8_ram() >>> 0) + a - DRAM,
        n
      );
      return n === 4
        ? b.getUint32(0, true)
        : n === 2
          ? b.getUint16(0, true)
          : b.getUint8(0);
    }
    return this.b.get(a, n);
  }
  put(a, v, n = 4) {
    if (a >= DRAM && a + n <= DRAM + RAM_SIZE) {
      const b = new DataView(
        this.m.HEAPU8.buffer,
        (this.m._m8_ram() >>> 0) + a - DRAM,
        n
      );
      if (n === 4) b.setUint32(0, v, true);
      else if (n === 2) b.setUint16(0, v, true);
      else b.setUint8(0, v);
      return;
    }
    this.b.put(a, v, n);
  }
  va(a) {
    a >>>= 0;
    if (!(this.cpr(1) & 1)) return a;
    const n = this.cpr(2, 0, 2) & 7,
      hi = n && a >>> (32 - n);
    const t =
      (this.cpr(2, 0, hi ? 1 : 0) & ~((1 << (hi ? 14 : 14 - n)) - 1)) >>> 0;
    const d = this.u(t + 4 * (a >>> 20));
    if ((d & 3) === 2) return ((d & 0xfff00000) | (a & 0xfffff)) >>> 0;
    if ((d & 3) === 1) {
      const l2 = this.u(((d & ~1023) >>> 0) + 4 * ((a >>> 12) & 255));
      if (l2 & 2) return ((l2 & ~4095) | (a & 4095)) >>> 0;
      if (l2 & 1) return ((l2 & ~65535) | (a & 65535)) >>> 0;
    }
    return null;
  }
  vread(a, n) {
    const b = new Uint8Array(n);
    let i = 0;
    while (i < n) {
      const p = this.va(a),
        l = Math.min(n - i, 4096 - (a & 4095));
      if (p === null || p < DRAM || p + l > DRAM + RAM_SIZE)
        throw new Error("No RAM mapping read " + hex(a, p) + " +" + n);
      b.set(this.ram().subarray(p - DRAM, p - DRAM + l), i);
      a += l;
      i += l;
    }
    return b;
  }
  vwrite(a, b) {
    let i = 0;
    while (i < b.length) {
      const p = this.va(a),
        l = Math.min(b.length - i, 4096 - (a & 4095));
      if (p === null || p < DRAM || p + l > DRAM + RAM_SIZE)
        throw new Error("No RAM mapping write " + hex(a, p) + " +" + b.length);
      this.ram().set(b.subarray(i, i + l), p - DRAM);
      a += l;
      i += l;
    }
  }
  vu(a) {
    return new DataView(this.vread(a, 4).buffer).getUint32(0, true);
  }
  vput(a, x) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, x, true);
    this.vwrite(a, b);
  }
  args(a, n) {
    const b = new DataView(this.vread(a, n * 4).buffer);
    return Array.from({ length: n }, (_, i) => b.getUint32(i * 4, true));
  }
  zread(a, n = 120) {
    const chars = [];
    for (let j = 0; j < n; j++) {
      const b = this.vread(a + 2 * j, 2);
      if (!(b[0] || b[1])) break;
      chars.push(b[0], b[1]);
    }
    return UTF16.decode(Uint8Array.from(chars));
  }
  request(line) {
    this.pending.add(line);
    if (this.vicmask[line >> 5] & (1 << (line & 31)))
      this.m._m8_setphase(this.ticklen);
  }
  vector(n) {
    this.error(this.m._m8_vector(n), "IRQ/exception vector");
  }
  irqdispatch() {
    for (const line of [...this.pending].sort((a, b) => a - b)) {
      const mask = 1 << (line & 31),
        ix = line >> 5;
      if (!(this.vicmask[ix] & mask)) continue;
      const base = 0x71200000 + (ix << 20);
      this.put(base + 8, mask);
      this.put(base, mask);
      this.put(base + 0xf00, line);
      this.put(0x71200f00, line);
      this.pending.delete(line);
      if (line === 50 || line === 5)
        this.iic.get(line === 50 ? 0x7f004000 : 0x7f00f000).con |= 16;
      return true;
    }
    return false;
  }
  timerExpire() {
    this.ticks++;
    // Bound only explicitly scoped live Opera link navigation. Preserve armed
    // interrupt delivery and keep the ordinary instruction budget otherwise.
    if (this.liveLinkQuantum && this.pending.size === 0)
      this.m._m8_setphase(this.ticklen - this.liveLinkQuantum);
    this.reg.set(0x7f006044, (this.reg.get(0x7f006044) || 0) | 0x200);
    if (this.vperiod && this.ticks % this.vperiod === 0) {
      if (
        (this.u(0x77100000) & 3) === 3 &&
        (this.u(0x77100130) & 0x1001) === 0x1001
      ) {
        this.reg.set(0x77100134, 2);
        this.request(30);
      }
    }
    this.put(0x71200008, 1 << 28);
    this.put(0x71200000, (1 << 28) & this.vicmask[0]);
    this.put(0x71200f00, 28);
    if (
      [
        1, 10, 100, 500, 1000, 2000, 5000, 10000, 20000, 30000, 40000, 50000,
        60000, 70000,
      ].includes(this.ticks)
    )
      this.log(
        "TICK",
        this.ticks,
        hex(this.rr(15), this.rr(16)),
        "ARM work approx",
        this.m._m8_work()
      );
  }
  io(wr, a, s, v) {
    this.eint?.write(wr, a, v);
    const key = a * 2 + Number(wr),
      pc = () => this.rr(15);
    const n = 1 + (this.mm.get(key) || 0);
    this.mm.set(key, n);
    if (n > this.limit) {
      this.log("MMIO POLL", hex(a, v, pc()), s);
      this.lastError = "MMIO poll limit";
      this.m._m8_stop();
      return 0;
    }
    if (wr && a === 0x7f006008)
      this.m._m8_enabled(Number(Boolean(v & 0x100000)));
    if (wr && a === 0x7f006044) {
      this.reg.set(
        a,
        (v & 0x1f) | ((this.reg.get(a) || 0) & 0x3e0 & ~(v & 0x3e0))
      );
      if (v & 0x200) {
        this.put(0x71200008, 0);
        this.put(0x71200000, 0);
      }
    }
    const vic = (a & 0xffefffff) >>> 0;
    if (wr && vic === 0x71200010) {
      this.vicmask[(a >>> 20) & 1] |= v;
      if ([...this.pending].some(l => this.vicmask[l >> 5] & (1 << (l & 31))))
        this.m._m8_setphase(this.ticklen);
    }
    if (wr && vic === 0x71200014) this.vicmask[(a >>> 20) & 1] &= ~v;
    if (!wr && vic === 0x71200010) this.put(a, this.vicmask[(a >>> 20) & 1]);
    if (a === 0x7f006040 && !wr) {
      const rate = Math.max(this.u(0x7f00603c), 1);
      this.put(
        a,
        rate -
          ((Math.trunc(
            (this.m._m8_phase() * rate) / Math.max(this.ticklen, 1)
          ) +
            n * 89) %
            rate)
      );
    }
    if (wr && a === 0x70100050) this.put(0x70100030, this.u(0x70100030) & ~v);
    if (wr && a === 0x70100020) this.put(0x70100030, 0x1c00);
    if (a >= 0x22000000 && a < 0x23000000 && wr)
      this.put(0x70100030, v === 3 ? 0xc40 : 0xc00);
    if (a >= 0x21000000 && a < 0x22000000) {
      if (!wr) this.put(a, 0xffffffff, s);
      this.put(0x70100030, wr ? 0xc20 : 0xc10);
    }
    if (!wr) {
      if (this.reg.has(a)) this.put(a, this.reg.get(a));
      if (a === HOME_DAT && this.homeKey)
        this.put(a, this.homeKey.dat(this.u(a)), s);
      if (a === 0x2303c400) this.put(a, this.u(a) & 0x3ff);
      if (a === 0x7e00f900) this.put(a, this.u(a) | 0xf00);
      if (a === 0x7e00f904) this.put(a, 1);
      if (a === 0x7e00f90c)
        this.put(a, ((this.u(0x7e00f810) >>> 10) & 0xfe) | 1);
      if (a === 0x7f005810) this.put(a, 6);
      if (a === 0x7e00b000 && this.u(a) & 1) {
        this.put(a, (this.u(a) & ~1) | 0x8000);
        this.put(a + 12, 830);
      }
    } else if (a === 0x7f005820) {
      this.com.push(clamp8(v));
      if (clamp8(v) === 10) {
        const line = UART.decode(Uint8Array.from(this.com)).replace(/\s+$/, "");
        if (this.shell && line.includes("Shell UI Init Complete"))
          this.shellUIReady = true;
        this.log("UART2>", line);
        this.com.length = 0;
      }
    }
    if (this.vperiod && a >>> 20 === 0x771) {
      if (wr && a === 0x77100134) this.reg.set(a, (this.reg.get(a) || 0) & ~v);
      if (!wr && a === 0x77100004) {
        const l = ((this.ticks % 16) * 32 + n * 9) % 512,
          st = l < 480 ? 2 : l < 488 ? 3 : l < 494 ? 0 : 1;
        this.put(a, (this.u(a) & 0x1fff) | (st << 13) | ((l % 480) << 16));
      }
    }
    if (a >>> 20 === 0x761) g2d(this, wr, a - 0x76100000, v, s);
    if ([0x7c2, 0x7c3, 0x7c4].includes(a >>> 20))
      sdhci(this, (a & ~4095) >>> 0, a & 4095, wr, v, s);
    const iic = this.iic.get((a & ~4095) >>> 0);
    if (iic) {
      this.touch?.readStart(iic, a & 4095, wr, v);
      iic.access(a & 4095, wr, v);
    }
    if (a >= 0x7f005000 && a < 0x7f005040) serialIO(this, wr, a, s, v);
    if ((this.trace && n <= 2) || this.lastError) {
      const r = [
        "MMIO",
        hex(pc()),
        wr ? "W" : "R",
        s,
        hex(a, wr ? v : this.u(a, s)),
      ];
      if (this.trace && n <= 2) this.log(...r);
      this.recentIO.push(r);
      if (this.recentIO.length > 24) this.recentIO.shift();
    }
    if (wr) {
      this.put(a, v, s);
      return 0;
    }
    return this.u(a, s);
  }
  hook(a, f) {
    const i = this.hooks.push(f);
    this.error(this.m._m8_watch(a, i), "add code hook " + hex(a));
  }
  code(id, a) {
    this.hooks[id - 1]?.(a);
  }
  badmem(type, a, n, v) {
    this.lastError = "bad physical memory";
    this.log(
      "UNMAPPED",
      type,
      hex(a, v),
      "size",
      n,
      "PC",
      hex(this.rr(15)),
      "at",
      this.ticks
    );
  }
  traceRegisters() {
    this.log(
      "CPU",
      this.ticks,
      hex(
        this.rr(15),
        this.rr(16),
        this.cpr(1),
        this.cpr(2),
        this.cpr(2, 0, 1),
        this.cpr(2, 0, 2)
      ),
      Array.from({ length: 15 }, (_, i) => hex(this.rr(i))).join(" "),
      "ARM work",
      this.m._m8_work()
    );
  }
  advance(target, batchTicks = 50) {
    let passes = 0;
    const until = Math.min(target, this.ticks + batchTicks);
    while (this.running && this.ticks < until) {
      this.touch?.schedule();
      this.homeKey?.schedule();
      this.sampleFrame();
      const e = this.m._m8_run(this.pc, 0xffffffff, 0);
      if (e === 10) {
        this.vector(1);
        this.pc = this.rr(15);
        continue;
      }
      if (e || this.lastError) {
        this.running = false;
        this.log("STOP", this.ticks, "error", e, this.lastError || "");
        this.traceRegisters();
        break;
      }
      if (this.m._m8_trip()) {
        if (
          !(this.rr(16) & 128) &&
          this.vicmask[0] & (1 << 28) &&
          (this.reg.get(0x7f006044) || 0) & 16
        ) {
          if (!(this.irqdispatch() || this.modem.rxirq())) this.timerExpire();
          this.vector(5);
          this.pc = this.rr(15);
        } else this.pc = (this.rr(15) | ((this.rr(16) >>> 5) & 1)) >>> 0;
      } else if (this.rr(15) === this.idlePC) {
        this.m._m8_setphase(0);
        this.timerExpire();
        this.pc = this.rr(15);
      } else {
        this.running = false;
        this.log(
          "STOP",
          this.ticks,
          "engine returned without a known IRQ/idle event",
          hex(this.rr(15))
        );
        this.traceRegisters();
      }
      if (++passes > 200000) {
        this.running = false;
        this.log("STOP", this.ticks, "stalled guest interrupt progress");
        this.traceRegisters();
        break;
      }
    }
    this.sampleFrame(true);
    return this.running && this.ticks < target;
  }
  sampleFrame(final = false) {
    if (
      !this.sample ||
      !this.frameSink ||
      this.lastSampleTick === this.ticks ||
      (!final && this.ticks % this.sample)
    )
      return;
    this.lastSampleTick = this.ticks;
    const base = 0x77100000,
      res = this.u(base + 0x18),
      w = (res & 2047) + 1,
      h = ((res >>> 11) & 2047) + 1;
    if (w < 2 || h < 2) return;
    const vid = this.u(base),
      ram = this.ram();
    for (let j = 0; j < 5; j++) {
      const wc = this.u(base + 32 + 4 * j),
        mode = (wc >>> 2) & 15;
      if (!wc || !(wc & 1)) continue;
      const pa = this.u(base + 0xa0 + 8 * j + 4 * ((wc >>> 20) & 1)),
        s = this.u(base + 0x100 + 4 * j),
        row = s & 0x1fff,
        stride = row + ((s >>> 13) & 0x1fff);
      if (
        pa < DRAM ||
        pa + stride * h > DRAM + RAM_SIZE ||
        !stride ||
        !(mode === 5 || mode === 11) ||
        row !== w * (mode === 5 ? 2 : 4)
      )
        continue;
      const raw = ram.subarray(pa - DRAM, pa - DRAM + stride * h);
      // Fast skip black and unchanged data (SHA-256 is verified off execution path).
      let hash = 2166136261,
        nonzero = false;
      for (let i = 0; i < raw.length; i++) {
        hash = Math.imul(hash ^ raw[i], 16777619);
        nonzero ||= !!raw[i];
      }
      if (!nonzero) continue;
      const key = hex(pa, hash),
        prev = this.lastSamples.get(j);
      if (key === prev) continue;
      this.lastSamples.set(j, key);
      this.frameSink({
        ticks: this.ticks,
        j,
        w,
        h,
        row,
        stride,
        pa,
        vid,
        wc,
        mode,
        bytes: raw.slice(),
      });
    }
  }
}
