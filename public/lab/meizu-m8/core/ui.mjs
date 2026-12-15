import { DESKTOP_SHA } from "./proof.mjs";
const $ = id => document.getElementById(id);
const device = $("screen"),
  g = device.getContext("2d", { alpha: false }),
  log = $("console"),
  menu = [...document.querySelectorAll("[data-page]")];
const deviceHome = $("device-home");
const labels = {
  home: "服务首页",
  news: "资讯",
  calendar: "日历",
  help: "帮助",
};
let worker = null,
  active = null,
  pointer = null;
let wstate = {
  frames: [],
  logs: [],
  pages: [],
  loaded: false,
  ready: false,
  error: null,
  smoke: null,
};
globalThis.m8State = wstate;
function noFrame() {
  g.fillStyle = "#080b10";
  g.fillRect(0, 0, device.width, device.height);
  $("waiting").hidden = false;
}
noFrame();
const factory = name =>
  new Worker(new URL("./worker.mjs", import.meta.url), {
    type: "module",
    name,
  });
function line(s) {
  wstate.logs.push(s);
  if (wstate.logs.length > 6000) wstate.logs.splice(0, 400);
  log.textContent = wstate.logs.slice(-190).join("\n");
  log.scrollTop = log.scrollHeight;
}
function navButtons() {
  device.dataset.touchEnabled = String(!!wstate.ready);
  if (deviceHome) deviceHome.disabled = !wstate.ready;
  for (const el of menu) {
    el.disabled = !wstate.ready;
    el.setAttribute(
      "aria-current",
      el.dataset.page === active ? "page" : "false"
    );
  }
}
async function draw(f) {
  const s = wstate,
    out = g.createImageData(f.h, f.w),
    p = out.data,
    raw = new DataView(f.bytes.buffer, f.bytes.byteOffset, f.bytes.byteLength),
    pix = f.mode === 5 ? 2 : 4;
  for (let y = 0; y < f.h; y++)
    for (let x = 0; x < f.w; x++) {
      const i = (x * f.h + f.h - 1 - y) * 4,
        j = y * f.stride + x * pix;
      if (pix === 2) {
        const c = raw.getUint16(j, true);
        p[i] = ((((c >>> 11) & 31) * 255) / 31) | 0;
        p[i + 1] = ((((c >>> 5) & 63) * 255) / 63) | 0;
        p[i + 2] = (((c & 31) * 255) / 31) | 0;
      } else {
        p[i] = raw.getUint8(j + 2);
        p[i + 1] = raw.getUint8(j + 1);
        p[i + 2] = raw.getUint8(j);
      }
      p[i + 3] = 255;
    }
  if (device.width !== f.h) device.width = f.h;
  if (device.height !== f.w) device.height = f.w;
  g.putImageData(out, 0, 0);
  $("waiting").hidden = true;
  $("lcd").textContent = `${f.h} × ${f.w}`;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", f.bytes));
  const sha = Array.from(digest, v => v.toString(16).padStart(2, "0")).join("");
  const record = { ticks: f.ticks, w: f.w, h: f.h, j: f.j, pa: f.pa, sha };
  s.frames.push(record);
  if (sha === DESKTOP_SHA && !s.referenceDesktop) {
    s.referenceDesktop = record;
  }
}
function fail(text) {
  wstate.error = text;
  wstate.ready = false;
  $("status").textContent = text;
  $("stop").disabled = true;
  $("boot").disabled = !$("rom").files.length;
  navButtons();
}
function handle({ data: d }) {
  switch (d.type) {
    case "log":
      line(d.text);
      break;
    case "frame":
      draw(d).catch(e => line(String(e)));
      break;
    case "stage":
      $("status").textContent = d.text;
      break;
    case "pending":
      $("status").textContent = d.page
        ? "原版 Opera 正在打开" + labels[d.page]
        : "正在处理原版 M8 触摸";
      break;
    case "desktop":
      wstate.desktopReady = d.info;
      wstate.ready = true;
      navButtons();
      $("status").textContent = "原版桌面就绪 · 点击左侧屏幕操作";
      break;
    case "home":
      (wstate.homes ||= []).push(d.info);
      wstate.ready = true;
      if (d.info.returned) active = null;
      navButtons();
      $("status").textContent = d.info.returned
        ? "已返回原版 M8 桌面"
        : d.info.events.length
          ? "原版系统已收到 M 键，未看到桌面切换"
          : "未观察到原版系统处理 M 键";
      break;
    case "tap-proof":
      (wstate.touches ||= []).push(d.info);
      break;
    case "tap":
      (wstate.touches ||= []).push(d.info);
      wstate.ready = true;
      active = null;
      navButtons();
      $("status").textContent = d.info.hardwareReads
        ? "原版触摸驱动已收到点击"
        : "本次未观察到设备接收触摸";
      break;
    case "status":
      wstate.ticks = d.ticks;
      wstate.shell = d.shell;
      wstate.elapsed = d.elapsed;
      $("tick").textContent = `${(d.ticks / 1000).toFixed(3)} 秒`;
      $("wall").textContent = `${Math.floor(d.elapsed)} 秒`;
      if (!wstate.desktopReady && !wstate.ready)
        $("status").textContent = d.shell
          ? "原版桌面正在绘制"
          : "原版固件正在冷启动";
      break;
    case "page":
      wstate.pages.push(d.info);
      wstate.ready = true;
      active = d.info.page;
      navButtons();
      $("status").textContent = d.info.paintProof
        ? labels[active] + "已显示 · 来宾 HTTP 与画面已匹配"
        : labels[active] + "已收到 HTTP · 画面待核验";
      break;
    case "broken":
      fail(d.text);
      break;
    case "error":
      line(d.text + "\n" + d.stack);
      fail(d.text);
      break;
  }
}
device.addEventListener("pointerdown", e => {
  if (!worker || !wstate.ready || !e.isPrimary || e.button !== 0) return;
  pointer = { id: e.pointerId, x: e.clientX, y: e.clientY };
});
device.addEventListener("pointercancel", () => {
  pointer = null;
});
device.addEventListener("pointerup", e => {
  const p = pointer;
  pointer = null;
  if (
    !worker ||
    !wstate.ready ||
    !p ||
    p.id !== e.pointerId ||
    Math.hypot(e.clientX - p.x, e.clientY - p.y) > 14
  )
    return;
  const r = device.getBoundingClientRect();
  const x = Math.floor(((e.clientX - r.left) * device.width) / r.width),
    y = Math.floor(((e.clientY - r.top) * device.height) / r.height);
  if (x < 0 || y < 0 || x >= device.width || y >= device.height) return;
  wstate.ready = false;
  navButtons();
  $("status").textContent = "正在处理原版 M8 触摸";
  worker.postMessage({ mode: "touch", x, y });
});
deviceHome?.addEventListener("click", () => {
  if (!worker || !wstate.ready) return;
  wstate.ready = false;
  navButtons();
  $("status").textContent = "正在短按原版机身 M 键";
  worker.postMessage({ mode: "home" });
});
for (const el of menu)
  el.onclick = () => {
    if (!worker || !wstate.ready) return;
    wstate.ready = false;
    navButtons();
    $("status").textContent = "正在打开" + labels[el.dataset.page];
    worker.postMessage({ mode: "navigate", page: el.dataset.page });
  };
$("smoke").onclick = () => {
  const w = factory("M8 Wasm smoke");
  $("smoke").disabled = true;
  wstate.smoke = null;
  w.onmessage = e => {
    if (e.data.type === "log") line(e.data.text);
    else if (e.data.type === "smoke" || e.data.type === "error") {
      wstate.smoke = e.data.type === "smoke" && e.data.passed;
      line(
        wstate.smoke
          ? "Browser Worker ARM/MMIO/MMU/exception smoke PASS"
          : e.data.text
      );
      $("smoke").disabled = false;
      w.terminate();
    }
  };
  w.onerror = e => {
    wstate.smoke = false;
    line(e.message);
    $("smoke").disabled = false;
    w.terminate();
  };
  w.postMessage({ mode: "smoke" });
};
$("rom").onchange = () => {
  $("boot").disabled = !$("rom").files.length || !$("stop").disabled;
};
$("stop").onclick = () => {
  worker?.terminate();
  worker = null;
  wstate.ready = false;
  navButtons();
  $("stop").disabled = true;
  $("boot").disabled = !$("rom").files.length;
  $("status").textContent = "已手动停止，保留最后一帧";
};
$("boot").onclick = async () => {
  const f = $("rom").files[0];
  if (!f) return;
  worker?.terminate();
  noFrame();
  active = null;
  wstate = {
    frames: [],
    logs: [],
    pages: [],
    loaded: false,
    ready: false,
    error: null,
    smoke: wstate.smoke,
  };
  globalThis.m8State = wstate;
  navButtons();
  $("boot").disabled = true;
  $("stop").disabled = false;
  log.textContent = "";
  $("status").textContent = "读取本机固件";
  try {
    const rom = await f.arrayBuffer();
    if ($("stop").disabled) return;
    worker = factory("M8 ARM1176 local service hub");
    worker.onmessage = handle;
    worker.onerror = e => {
      line(e.message);
      fail("Worker 启动失败");
    };
    wstate.loaded = true;
    worker.postMessage({ mode: "boot", rom }, [rom]);
  } catch (e) {
    line(String(e));
    fail(String(e));
  }
};
