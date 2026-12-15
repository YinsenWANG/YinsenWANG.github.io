/* Offline, fixed-corpus WinCE guest loopback. A host button selects a page id;
 * the only URL injected into the guest is a corresponding local fixture URL.
 * The browser process, TCP/IP, Winsock and page rendering are unmodified. */
import { hex } from "./board.mjs";
import { PAGES } from "./corpus.mjs";
const A = {
  GetMessageW: 0x400251dc,
  CreateProcessW: 0x400289a0,
  GetLastError: 0x40026ea8,
  LoadLibraryW: 0x4003ba18,
  SetWindowTextW: 0x40023254,
  CloseHandle: 0x40028ff8,
  WSAStartup: 0x40243e20,
  WSAConnect: 0x402445d8,
  WSAGetLastError: 0x402444d8,
  select: 0x40244e08,
  socket: 0x40242408,
  bind: 0x40242890,
  listen: 0x40244550,
  accept: 0x402426bc,
  recv: 0x40246340,
  send: 0x402465dc,
  closesocket: 0x40242430,
};
export const PORT = 39887;
const ORIGIN = `http://127.0.0.1:${PORT}`,
  APP = "\\Program Files\\WebBrowser\\WebBrowser.exe";
const SIGN = "f0402de90340a0e10250a0e10160a0e10070a0e1e4feffeb0430a0e10520a0e1";
const enc = new TextEncoder(),
  dec = new TextDecoder(),
  FAIL = 0xffffffff;
const byteshex = b =>
  Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
function ws(s) {
  const b = new Uint8Array((s.length + 1) * 2);
  const v = new DataView(b.buffer);
  for (let i = 0; i < s.length; i++) v.setUint16(i * 2, s.charCodeAt(i), true);
  return b;
}
function ints(...vals) {
  const b = new Uint8Array(vals.length * 4);
  const v = new DataView(b.buffer);
  vals.forEach((x, i) => v.setUint32(i * 4, x, true));
  return b;
}
function join(a, b) {
  const c = new Uint8Array(a.length + b.length);
  c.set(a);
  c.set(b, a.length);
  return c;
}

export function loopbackHub(b) {
  const pages = { ...PAGES };
  let phase = "idle",
    tx = null,
    sp = 0,
    preserved = null,
    next = null,
    callName = "",
    listener = null,
    client = null,
    visits = new Map(),
    serial = 0;
  let afterResume = "idle";
  const browsers = new Set(),
    readReturns = new Map(),
    receiveHooks = new Set();
  const call = (name, args, cb) => {
    callName = name;
    next = cb;
    for (let i = 0; i < Math.min(args.length, 4); i++) b.wr(i, args[i]);
    if (args.length > 4) b.vwrite(sp, ints(...args.slice(4)));
    b.wr(13, sp);
    b.wr(14, A.GetMessageW + 4);
    b.wr(15, A[name]);
  };
  function finish(reason, error = "", rest = "idle") {
    if (error) tx.error = error;
    if (reason) b.log("HUB-RETURN", b.ticks, tx.seq, tx.page, reason, error);
    afterResume = rest;
    phase = "resume";
    b.wr(16, preserved[16]);
    for (let i = 0; i < 15; i++) b.wr(i, preserved[i]);
    b.wr(15, A.GetMessageW);
  }
  const error = s =>
    call("WSAGetLastError", [], v =>
      finish("native WSA error", s + " failed; WSA " + v)
    );
  function accepted(r) {
    if (r === FAIL) return error("accept");
    client = r;
    tx.request = new Uint8Array();
    tx.sent = 0;
    ++tx.connections;
    call("recv", [client, sp + 0x440, 1024, 0], receive);
  }
  function wrote(r) {
    if (r === FAIL || r === 0) return error("send");
    tx.sent += r;
    if (tx.sent < tx.response.length)
      return call(
        "send",
        [client, sp + 0x440 + tx.sent, tx.response.length - tx.sent, 0],
        wrote
      );
    b.log(
      "GUEST-HTTP-TX",
      b.ticks,
      tx.seq,
      tx.page,
      tx.sent,
      dec.decode(tx.response.subarray(0, 15))
    );
    call("closesocket", [client], () => {
      if (tx.requestMatched)
        return finish("one native HTTP response transmitted");
      if (tx.connections >= 3)
        return finish(
          "unexpected guest requests",
          "no exact route after three accepts"
        );
      if (tx.passive) {
        tx.nextScan = b.ticks + 200;
        return finish("", "", "armed");
      }
      call("accept", [listener, 0, 0], accepted);
    });
  }
  function receive(r) {
    if (r === FAIL) return error("recv");
    tx.request = join(tx.request, b.vread(sp + 0x440, r));
    const raw = dec.decode(tx.request),
      head = raw.split("\r\n", 1)[0];
    if (!raw.includes("\r\n\r\n") && r && tx.request.length < 8192)
      return call("recv", [client, sp + 0x440, 1024, 0], receive);
    if (tx.passive && !tx.page) {
      const candidate = /^GET (\/[^ \r\n]+) HTTP\/1\.[01]$/.exec(head)?.[1];
      const id = Object.keys(pages).find(id => pages[id].path === candidate);
      if (id) {
        tx.page = id;
        tx.target = candidate;
      }
    }
    const ok =
      !!tx.page &&
      (head === `GET ${tx.target} HTTP/1.1` ||
        head === `GET ${tx.target} HTTP/1.0`);
    const ua = raw.split("\r\n").find(s => /^user-agent:/i.test(s)) || "";
    tx.requestMatched = ok;
    if (ok) {
      tx.live = !!pages[tx.page].live;
      tx.getTick = b.ticks;
      tx.ua = ua;
      tx.receivedBytes = tx.request.length;
    }
    b.log(
      "GUEST-HTTP-RX",
      b.ticks,
      tx.seq,
      tx.page,
      tx.request.length,
      ok ? "MATCH" : "UNEXPECTED",
      JSON.stringify(head),
      JSON.stringify(ua)
    );
    const body = enc.encode(ok ? pages[tx.page].html : "Not Found.");
    tx.response = join(
      enc.encode(
        `HTTP/1.0 ${ok ? "200 OK" : "404 Not Found"}\r\nContent-Type: text/html; charset=${tx.live ? "utf-8" : "us-ascii"}\r\nContent-Length: ${body.length}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n`
      ),
      body
    );
    if (tx.response.length > 1024)
      throw Error("The authored payload exceeds the scratch capacity");
    b.vwrite(sp + 0x440, tx.response);
    call("send", [client, sp + 0x440, tx.response.length, 0], wrote);
  }
  function launch() {
    b.log("HUB-NATIVE-NAV", b.ticks, tx.seq, tx.page, tx.source, tx.target);
    call(
      "CreateProcessW",
      [sp + 0xa0, sp + 0x100, 0, 0, 0, 0, 0, 0, 0, sp + 0x80],
      r => {
        if (!r)
          return call("GetLastError", [], e =>
            finish("native CreateProcessW failed", "WinCE " + e)
          );
        const [process, thread, pid, tid] = b.args(sp + 0x80, 4);
        b.log("NET-SPAWNED", b.ticks, tx.seq, hex(process, thread, pid, tid));
        const listen = () => call("accept", [listener, 0, 0], accepted);
        if (process && thread)
          call("CloseHandle", [thread], () =>
            call("CloseHandle", [process], listen)
          );
        else listen();
      }
    );
  }
  function opened(r) {
    if (r === FAIL) return error("socket");
    listener = r;
    call("bind", [listener, sp + 0x420, 16], r => {
      if (r === FAIL) {
        listener = null;
        return error("bind");
      }
      call("listen", [listener, 2], r => {
        if (r === FAIL) {
          listener = null;
          return error("listen");
        }
        b.log("GUEST-HTTP-LISTEN", b.ticks, ORIGIN, "guest only");
        launch();
      });
    });
  }
  function loaded(r) {
    if (!r)
      return call("GetLastError", [], e =>
        finish("LoadLibraryW failed", "WinCE " + e)
      );
    call("WSAStartup", [0x202, sp + 0x200], r => {
      if (r) return finish("WSAStartup failed", "WSA " + r);
      call("socket", [2, 1, 6], opened);
    });
  }
  function poll() {
    b.vwrite(sp + 0x880, ints(1, listener));
    b.vwrite(sp + 0x890, ints(0, 0));
    call("select", [0, sp + 0x880, 0, 0, sp + 0x890], r => {
      if (r === FAIL) return error("select");
      if (r === 0) {
        tx.nextScan = b.ticks + 150;
        return finish("", "", "armed");
      }
      b.log(
        "HUB-PASSIVE-ACCEPT",
        b.ticks,
        tx.seq,
        "native input caused a guest request"
      );
      call("accept", [listener, 0, 0], accepted);
    });
  }
  b.hook(A.GetMessageW, () => {
    if (phase === "resume") {
      if (b.cpr(2) === b.shell && b.rr(13) === preserved[13])
        phase = afterResume;
      return;
    }
    if (
      phase !== "armed" ||
      b.ticks < 58100 ||
      b.ticks < (tx.nextScan || 0) ||
      !b.shell ||
      b.cpr(2) !== b.shell ||
      (b.rr(16) & 31) !== 16
    )
      return;
    preserved = Array.from({ length: 17 }, (_, i) => b.rr(i));
    sp = (b.rr(13) - 0xa00) & ~7;
    const sockaddr = Uint8Array.from([
      2,
      0,
      PORT >>> 8,
      PORT & 255,
      127,
      0,
      0,
      1,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ]);
    for (const [o, v] of [
      [0x40, ws("WS2.dll")],
      [0x80, new Uint8Array(16)],
      [0xa0, ws(APP)],
      [0x100, ws(ORIGIN + tx.target)],
      [0x200, new Uint8Array(512)],
      [0x420, sockaddr],
    ])
      b.vwrite(sp + o, v);
    phase = "active";
    if (tx.passive) poll();
    else if (listener !== null) launch();
    else call("LoadLibraryW", [sp + 0x40], loaded);
  });
  b.hook(A.GetMessageW + 4, () => {
    if (phase === "active" && b.cpr(2) === b.shell && b.rr(13) === sp) {
      const r = b.rr(0);
      b.log("NET-RET", b.ticks, tx.seq, callName, hex(r));
      next(r);
    }
  });
  b.hook(0x0007a244, a => {
    try {
      if (byteshex(b.vread(a, 32)) === SIGN) {
        const asid = b.cpr(2);
        browsers.add(asid);
        b.log("NET-APP-ENTRY", b.ticks, hex(a, asid), SIGN);
      }
    } catch {}
  });
  b.hook(A.SetWindowTextW, () => {
    if (!tx?.page || !browsers.has(b.cpr(2))) return;
    try {
      const s = b.zread(b.rr(1), 64);
      if (!tx.titleTick && s === pages[tx.page].title) {
        tx.titleTick = b.ticks;
        b.log("GUEST-TITLE", b.ticks, tx.seq, tx.page, s);
      }
    } catch {}
  });
  for (const f of ["WSAConnect", "send", "recv"])
    b.hook(A[f], () => {
      if (!tx || !browsers.has(b.cpr(2))) return;
      if (f === "WSAConnect")
        b.log(
          "NET-APP-CONNECT",
          b.ticks,
          tx.seq,
          byteshex(b.vread(b.rr(1), 16))
        );
      if (f === "send")
        b.log(
          "NET-APP-SEND",
          b.ticks,
          tx.seq,
          JSON.stringify(dec.decode(b.vread(b.rr(1), Math.min(196, b.rr(2)))))
        );
      if (f === "recv") {
        const lr = b.rr(14),
          sp = b.rr(13),
          asid = b.cpr(2);
        readReturns.set(`${asid}:${lr}:${sp}`, {
          tx,
          address: b.rr(1),
          cap: b.rr(2),
        });
        if (!receiveHooks.has(lr)) {
          receiveHooks.add(lr);
          b.hook(lr, () => {
            const key = `${b.cpr(2)}:${lr}:${b.rr(13)}`,
              item = readReturns.get(key);
            if (!item) return;
            readReturns.delete(key);
            const r = b.rr(0);
            if (tx !== item.tx || r === 0 || r > 8192 || r > item.cap) return;
            tx.actual = join(tx.actual, b.vread(item.address, r));
            const match =
              tx.requestMatched &&
              tx.response &&
              tx.actual.length === tx.response.length &&
              tx.response.every((v, i) => tx.actual[i] === v);
            if (match) tx.readTick = b.ticks;
            b.log(
              "NET-APP-RX",
              b.ticks,
              tx.seq,
              tx.page,
              r,
              "total",
              tx.actual.length,
              "response bytes match",
              Boolean(match)
            );
          });
        }
      }
    });
  return {
    setBlogPages(entries) {
      Object.assign(pages, entries);
    },
    get current() {
      return tx;
    },
    get idle() {
      return phase === "idle";
    },
    begin(page, source) {
      if (!Object.hasOwn(pages, page) || phase !== "idle") return null;
      const count = visits.get(page) || 0,
        n = ++serial;
      visits.set(page, count + 1);
      const target = pages[page].path + (count ? `?visit=${n}` : "");
      tx = {
        seq: n,
        page,
        source,
        target,
        start: b.ticks,
        requestMatched: false,
        connections: 0,
        sent: 0,
        readTick: null,
        error: "",
        actual: new Uint8Array(),
      };
      phase = "armed";
      return tx;
    },
    beginPassive() {
      if (phase !== "idle" || listener === null) return null;
      tx = {
        seq: ++serial,
        passive: true,
        page: null,
        source: "guest-canvas-tap",
        target: "",
        start: b.ticks,
        requestMatched: false,
        connections: 0,
        sent: 0,
        readTick: null,
        error: "",
        actual: new Uint8Array(),
      };
      phase = "armed";
      return tx;
    },
    endPassive() {
      if (!tx?.passive || tx.page) return false;
      if (phase === "armed") {
        phase = "idle";
        return true;
      }
      if (phase === "resume" && afterResume === "armed") {
        afterResume = "idle";
        return true;
      }
      return phase === "idle";
    },
  };
}
