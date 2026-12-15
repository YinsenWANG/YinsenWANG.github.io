/* M8 keyboard not yet implemented. Reproduce the native verified guest dummy
 * data disk, UART modulation, and minimal S3C6410 device behavior. */
import { hex } from "./board.mjs";
import { seedDemoMedia } from "./demo-media.mjs";
const RAM = 0x50000000,
  END = 0x60000000;
const E = new TextEncoder();
const arr = (...v) => Uint8Array.from(v);
const ab = (...v) => new Uint8Array(v);
const byteshex = b =>
  Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
const zstr = s =>
  Uint8Array.from(
    [...s, "\0"].flatMap(c => [c.charCodeAt(0) & 255, c.charCodeAt(0) >>> 8])
  );
const u32s = (...a) => {
  const b = new Uint8Array(4 * a.length),
    d = new DataView(b.buffer);
  a.forEach((v, i) => d.setUint32(i * 4, v, true));
  return b;
};
const cat = (...a) =>
  new Uint8Array(a.reduce((n, b) => n + b.length, 0)).map((_, i) => {
    for (const b of a) {
      if (i < b.length) return b[i];
      i -= b.length;
    }
    return 0;
  });
function diskImage(b, isrom) {
  const s = isrom ? 64 : 63,
    size = isrom ? 0x06500000 : 0x3000000,
    sectors = size >>> 9;
  const x = new Uint8Array(s * 512 + size),
    v = new DataView(x.buffer);
  x.set([isrom ? 0x80 : 0, 1, 1, 0, isrom ? 0x21 : 6, 0xfe, 0xff, 0xff], 446);
  v.setUint32(454, s, true);
  v.setUint32(458, sectors, true);
  v.setUint16(510, 0xaa55, true);
  if (isrom) x.set(b.ram().subarray(0x1c00000, 0x1c00000 + size), s * 512);
  else {
    const at = s * 512,
      p = new DataView(x.buffer, at, 512),
      fs = 100;
    x.set([0xeb, 0x3c, 0x90, ...E.encode("MSDOS5.0")], at);
    p.setUint16(11, 512, true);
    p.setUint8(13, 4);
    p.setUint16(14, 1, true);
    p.setUint8(16, 2);
    p.setUint16(17, 512, true);
    p.setUint16(19, 0, true);
    p.setUint8(21, 248);
    p.setUint16(22, fs, true);
    p.setUint16(24, 63, true);
    p.setUint16(26, 16, true);
    p.setUint32(28, s, true);
    p.setUint32(32, sectors, true);
    p.setUint8(36, 0x80);
    p.setUint8(38, 0x29);
    p.setUint32(39, 0x08090809, true);
    x.set(E.encode("M8DATA     FAT16   "), at + 43);
    p.setUint16(510, 0xaa55, true);
    for (const f of [s + 1, s + 1 + fs])
      x.set([0xf8, 0xff, 0xff, 0xff], f * 512);
    seedDemoMedia(x, s, b.demoMedia);
  }
  return x;
}
function disk(b, isrom, index, exports) {
  const name = isrom ? "SMFlash" : "FlashDisk",
    x = diskImage(b, isrom),
    sectors = x.length / 512;
  if (!isrom) b.localFlash = x;
  b.log("VIRTUAL", name, sectors, "x 512");
  const call = (code, ip, isz, op, osz, ret) => {
    const out = (addr, data) => {
      b.vwrite(addr, data);
      if (ret) b.vput(ret, data.length);
      return 1;
    };
    if (code === 0x71800) {
      const v = new Uint8Array(80);
      v.set(u32s(80));
      v.set(zstr(name), 4);
      v.set(u32s(1, isrom ? 4 : 2, isrom ? 2 : 1), 68);
      return out(ip, v);
    }
    if (code === 0x71c00 || code === 1)
      return out(code !== 1 ? op : ip, u32s(sectors, 512, 1, 1, sectors, 8));
    if (code === 9) return out(op, zstr(isrom ? "ResidentFlash" : "FlashDisk"));
    if ([4, 5, 0x71c04].includes(code)) return 1;
    if ([2, 3, 0x75c08, 0x79c0c].includes(code)) {
      const wr = code === 3 || code === 0x79c0c;
      const [lba, num, sg] = b.args(ip, 5);
      let pos = lba * 512;
      const end = pos + num * 512;
      if (end > x.length || (wr && isrom) || !sg || sg > 256) {
        b.log("VDISK INVALID", name, code, lba, num, sg);
        b.vput(ip + 12, 87);
        return 0;
      }
      for (let j = 0; j < sg; j++) {
        const [a, len] = b.args(ip + 20 + 8 * j, 2),
          l = Math.min(len, end - pos);
        if (wr) x.set(b.vread(a, l), pos);
        else b.vwrite(a, x.subarray(pos, pos + l));
        pos += l;
      }
      b.vput(ip + 12, pos === end ? 0 : 87);
      if (ret) b.vput(ret, num * 512);
      return +(pos === end);
    }
    return 0;
  };
  Object.entries(exports).forEach(([f, a]) =>
    b.hook(a, () => {
      let r = 0;
      if (f === "IOControl")
        r = call(b.rr(1), b.rr(2), b.rr(3), ...b.args(b.rr(13), 3));
      else if (f === "Init") {
        b.log("VDISK INIT", name, b.zread(b.rr(0)));
        r = 0x4d380000 + index;
      } else if (f === "Open") {
        b.log("VDISK OPEN", name);
        r = 0x4d381000 + index;
      } else if (["Deinit", "Close", "PowerUp", "PowerDown"].includes(f)) r = 1;
      b.wr(0, r);
      b.wr(15, b.rr(14));
    })
  );
}
export function initDevices(b) {
  disk(b, true, 0, {
    Close: 0xc0d01c40,
    Deinit: 0xc0d01c8c,
    IOControl: 0xc0d01cf0,
    Init: 0xc0d01b5c,
    Open: 0xc0d01cac,
    PowerDown: 0xc0d01ff8,
    PowerUp: 0xc0d01ff4,
    Read: 0xc0d01fdc,
    Seek: 0xc0d01fec,
    Write: 0xc0d01fe4,
  });
  disk(b, false, 1, {
    Close: 0xc0d19ec8,
    Deinit: 0xc0d19f14,
    IOControl: 0xc0d1a65c,
    Init: 0xc0d19d50,
    Open: 0xc0d19fb0,
    PowerDown: 0xc0d187c8,
    PowerUp: 0xc0d184e4,
    Read: 0xc0d1a028,
    Seek: 0xc0d1a038,
    Write: 0xc0d1a030,
  });
  b.modem.install();
  const ev = (a, name) =>
    b.hook(a, () => b.log("GUEST ENTRY", b.ticks, name, hex(a)));
  ev(0xc0182280, "filesys.dll");
  ev(0xc02e11b8, "device.dll");
  ev(0xc026cc34, "gwes.dll");
  ev(0xc0cd2aac, "s3c6410_disp.dll");
  ev(0xc0ca5940, "DrvEnableDriver");
  const maystr = (i, n = 120) => {
    try {
      return b.rr(i) >= 0x10000 ? b.zread(b.rr(i), n) : "";
    } catch {
      return "";
    }
  };
  for (const a of [0xc00a93e8, 0x400289a0])
    b.hook(a, () =>
      b.log("CreateProcessW", b.ticks, maystr(0), maystr(1), hex(b.rr(14)))
    );
  for (const a of [0xc00bc488, 0x4003ba30])
    b.hook(a, () => b.log("LoadDriver", b.ticks, maystr(0)));
  b.hook(0x00062d30, a => {
    let sig;
    try {
      sig = byteshex(b.vread(a, 32));
    } catch {
      return;
    }
    if (
      sig === "f0402de90340a0e10250a0e10160a0e10070a0e181feffeb0430a0e10520a0e1"
    ) {
      b.shell = b.cpr(2);
      b.log("APP-ENTRY MiniOneShell.exe", b.ticks, hex(a, b.shell), sig);
    }
  });
  b.hook(0x4002302c, () => {
    if (!b.shell || b.cpr(2) !== b.shell) return;
    b.log("SHELL WINDOW", b.ticks, maystr(1), maystr(2));
  });
  for (const a of [0xc00aa324, 0x4002af68])
    b.hook(a, () => {
      if (!b.shell || b.cpr(2) !== b.shell) return;
      b.log("SIGNAL STARTED", b.ticks, b.rr(0), hex(b.rr(14)));
    });
}
export function createIIC(b, base, line) {
  return {
    base,
    con: 0,
    addr: 0,
    data: [],
    adr: new Map(),
    regs: new Map(),
    access(o, wr, v) {
      if (!wr) {
        if (o === 0) b.put(base, this.con);
        if (o === 12 && (b.u(base + 4) & 0xc0) === 0x80) {
          const a = this.adr.get(this.addr) || 0;
          let byte = this.regs.get(this.addr * 256 + a) || 0;
          if (
            this.addr === 0x80 &&
            a === 0x60 &&
            this.regs.get(0x82 * 256 + 1) === 0xe6
          )
            byte = 0;
          byte = b.touch?.readData(base, this.addr, a) ?? byte;
          if (b.trace)
            b.log("IIC READ", b.ticks, hex(base, this.addr, a, byte));
          this.adr.set(this.addr, (a + 1) & 255);
          b.put(base + o, byte);
          this.data.push(byte);
        }
        return;
      }
      if (o === 4) {
        if (!(v & 0x20)) {
          b.pending.delete(line);
          if (this.data.length) {
            if (v & 0x40) {
              let [a, ...xs] = this.data;
              for (const x of xs) {
                this.regs.set(this.addr * 256 + a, x);
                a = (a + 1) & 255;
              }
              this.adr.set(this.addr, a);
            }
            this.data.length = 0;
          }
        } else {
          this.addr = b.u(base + 12) & 0xfe;
          this.data.length = 0;
          b.request(line);
        }
      }
      if (o === 12 && (b.u(base + 4) & 0xe0) === 0xe0) this.data.push(v & 255);
      if (o === 0) {
        this.con = v;
        if (!(v & 16) && b.u(base + 4) & 32) b.request(line);
      }
    },
  };
}
export function sdhci(b, base, off, wr, v, s) {
  if (!wr) {
    if (off === 0x2f) b.put(base + off, 0, 1);
    if (off === 0x2c) b.put(base + off, b.u(base + off) | 2, s);
    if (off === 0x24) b.put(base + off, 0x2f020000, s);
    if (off === 0x40) b.put(base + off, 0x01e80080, s);
    if (off === 0x30 || off === 0x32) b.put(base + off, 0, s);
  }
}
function csum(a) {
  let x = 0xff;
  for (const y of a) {
    x ^= y;
    for (let j = 0; j < 8; j++) x = (x >>> 1) ^ (x & 1 ? 0xe0 : 0);
  }
  return x ^ 0xff;
}
export function makeModem(b) {
  const m = {
    buffer: [],
    direct: [],
    irq: 0,
    frame(a, c, body = arr()) {
      const header = arr(a, c, (body.length << 1) | 1);
      const bytes = [0xf9, ...header, ...body, csum(header), 0xf9];
      this.buffer.push(...bytes);
      this.irq = 1;
      b.m._m8_setphase(b.ticklen);
    },
    txframe(p) {
      const [_, a, c] = p;
      if (c === 0x3f || c === 0x53) this.frame(a, 0x73);
      else if (c === 0xff || c === 0xef) {
        const data = p.slice(4, -2),
          str = new TextDecoder().decode(data);
        if (a >>> 2 === 0 && data.length && data[0] & 2) {
          this.frame(1, c, arr(data[0] & 0xfd, ...data.subarray(1)));
          if (data[0] === 0xe3)
            this.frame(1, c, arr(...data.subarray(0, 3), 0x8d));
        } else if (str.toUpperCase().startsWith("AT")) {
          let r = "\r\nOK\r\n";
          if (str.includes("CPIN?")) r = "\r\n+CME ERROR: 10\r\n";
          else if (str.includes("CREG?")) r = "\r\n+CREG: 0,0\r\nOK\r\n";
          this.frame(a & 0xfd, c, E.encode(r));
        }
      }
    },
    rxirq() {
      if (!this.irq || !this.buffer.length || !(b.vicmask[1] & 0x20))
        return false;
      b.put(0x71300008, 0x20);
      b.put(0x71300000, 0x20);
      b.put(0x71200f00, 37);
      b.put(0x71300f00, 37);
      b.put(0x7f005030, 1);
      b.put(0x7f005034, 1);
      this.irq = 0;
      return true;
    },
    serial(fn) {
      const [h, p, n, r3] = [0, 1, 2, 3].map(i => b.rr(i));
      const done = r => {
        b.wr(0, r);
        b.wr(15, b.rr(14));
      };
      if (fn === "Write") {
        const out = b.vread(p, n);
        if (out[0] === 65 && out[1] === 84) {
          this.direct = [...E.encode("\r\nOK\r\n")];
          done(n);
        } else if (out[0] === 0xf9 && n >= 6) {
          this.txframe(out);
          done(n);
        } else if (out[0] === 0xc0 && out[1] === 64 && out[2] === 65) done(n);
      } else if (fn === "Read" && this.direct.length) {
        const take = Math.min(n, this.direct.length);
        b.vwrite(p, arr(...this.direct.splice(0, take)));
        done(take);
      } else if (fn === "IOControl") {
        const [op, osz, ret] = b.args(b.rr(13), 3);
        if (p === 0x1b0034 && osz === 4) {
          b.vput(op, 0xb0);
          if (ret) b.vput(ret, 4);
          done(1);
        }
        if (p === 0x1b002c && this.direct.length && osz === 4) {
          b.vput(op, 1);
          if (ret) b.vput(ret, 4);
          done(1);
        }
      }
    },
    install() {
      for (const [f, a] of Object.entries({
        Read: 0xc10a66b0,
        Write: 0xc10a7fec,
        IOControl: 0xc10a6c98,
      }))
        b.hook(a, () => this.serial(f));
    },
  };
  return m;
}
export function serialIO(b, wr, a, s, v) {
  const m = b.modem;
  if (wr) {
    if (a === 0x7f005030 || a === 0x7f005034) {
      b.reg.set(a, 0);
      if (v & 1) {
        b.put(0x71300008, 0);
        b.put(0x71300000, 0);
        if (m.buffer.length) {
          m.irq = 1;
          b.m._m8_setphase(b.ticklen);
        }
      }
    }
    return;
  }
  if (a === 0x7f005010) b.put(a, 6 | +!!m.buffer.length);
  if (a === 0x7f005018) b.put(a, Math.min(63, m.buffer.length));
  if (a === 0x7f00501c) b.put(a, 1);
  if (a === 0x7f005024) b.put(a, m.buffer.shift() || 0, s);
  if (a === 0x7f005030 || a === 0x7f005034) b.put(a, +!!m.buffer.length);
}
const G = 0x76100000,
  goffs = [
    0x730, 0x734, 0x510, 0x514, 0x204, 0x208, 0x214, 0x218, 0x304, 0x308, 0x314,
    0x318, 0x324, 0x328, 0x334, 0x338, 0x344, 0x348, 0x34c, 0x410, 0x420, 0x500,
  ];
function surface(b, a, fmt, w, h) {
  if (
    ![0, 4, 5].includes(fmt) ||
    a < RAM ||
    w <= 0 ||
    w > 4096 ||
    h <= 0 ||
    h > 4096
  )
    return null;
  const bio = fmt === 0 ? 2 : 4;
  if (a + w * h * bio > END || a % bio) return null;
  return fmt === 0
    ? new Uint16Array(b.ram().buffer, b.ram().byteOffset + a - RAM, w * h)
    : new Uint32Array(b.ram().buffer, b.ram().byteOffset + a - RAM, w * h);
}
export function g2d(b, wr, off, v) {
  if (!wr) {
    if (off === 0x10) b.put(G + off, 0x200);
    return;
  }
  if (![0x100, 0x104, 0x108].includes(off)) return;
  if (off === 0x104)
    blit(
      b,
      goffs.map(p => b.u(G + p))
    );
  if (b.u(G + 4) & 0x600) {
    b.put(G + 0xc, 0x80000600);
    b.request(11);
  }
}
function blit(b, p) {
  let [
    sa,
    da,
    sm,
    dm,
    sw,
    sh,
    dw,
    dh,
    sx,
    sy,
    sx2,
    sy2,
    x,
    y,
    x2,
    y2,
    ox,
    oy,
    rot,
    rop,
    alpha,
    fg,
  ] = p;
  const w = x2 - x + 1,
    h = y2 - y + 1;
  if (w <= 0 || h <= 0 || w > 2048 || h > 2048) return;
  const dp = surface(b, da, dm, dw, dh),
    pat = (rop & 255) === 0xaa;
  if (!dp || dm !== 0) return;
  const sp = pat ? null : surface(b, sa, sm, sw, sh);
  const sxw = Math.min(sx2 + 1, sw) - sx,
    syh = Math.min(sy2 + 1, sh) - sy;
  if (!pat && (!sp || sxw <= 0 || syh <= 0)) return;
  let rw = w,
    rh = h;
  if (rot === 8) {
    y -= w - 1;
    rw = h;
    rh = w;
  } else if (rot === 2) {
    x -= h - 1;
    rw = h;
    rh = w;
  } else if (rot === 4) {
    x -= w - 1;
    y -= h - 1;
  } else if (rot !== 1) return;
  const [xlo, ylo, xhi, yhi] = [0x224, 0x228, 0x234, 0x238].map(o =>
    b.u(G + o)
  );
  const l = Math.max(0, x, xlo),
    t = Math.max(0, y, ylo),
    r = Math.min(dw, x + rw, xhi + 1),
    d = Math.min(dh, y + rh, yhi + 1);
  if (l >= r || t >= d) return;
  const blend = rop & 0x1c00,
    code = rop & 255;
  if (![0xfc, 0xaa, 0xf0].includes(code)) return;
  const ol = r - l,
    oh = d - t,
    pixels = new Uint32Array(ol * oh);
  if (pat) {
    pixels.fill(fg & 65535);
    sm = 0;
  } else {
    for (let j = t; j < d; j++)
      for (let i = l; i < r; i++) {
        const dx = i - x,
          dy = j - y;
        let u = dx,
          v = dy;
        if (rot === 8) {
          u = w - 1 - dy;
          v = dx;
        } else if (rot === 2) {
          u = dy;
          v = h - 1 - dx;
        } else if (rot === 4) {
          u = w - 1 - dx;
          v = h - 1 - dy;
        }
        pixels[(j - t) * ol + i - l] =
          sp[
            (sy + Math.floor((v * syh) / h)) * sw +
              sx +
              Math.floor((u * sxw) / w)
          ];
      }
  }
  for (let j = t; j < d; j++)
    for (let i = l; i < r; i++) {
      const pix = pixels[(j - t) * ol + i - l],
        didx = j * dw + i;
      const c =
        sm === 0
          ? pix
          : (((pix >>> 19) & 31) << 11) |
            (((pix >>> 10) & 63) << 5) |
            ((pix >>> 3) & 31);
      if (code === 0xfc) {
        dp[didx] |= c;
        continue;
      }
      const a =
        blend === 0x800
          ? alpha & 255
          : blend === 0x400 && sm === 4
            ? pix >>> 24
            : 255;
      if (a >= 255) {
        dp[didx] = c;
        continue;
      }
      const p0 = dp[didx],
        j1 = 255 - a;
      dp[didx] =
        (Math.trunc(
          (((c >>> 11) & 31) * a + ((p0 >>> 11) & 31) * j1 + 127) / 255
        ) <<
          11) |
        (Math.trunc(
          (((c >>> 5) & 63) * a + ((p0 >>> 5) & 63) * j1 + 127) / 255
        ) <<
          5) |
        Math.trunc(((c & 31) * a + (p0 & 31) * j1 + 127) / 255);
    }
}
