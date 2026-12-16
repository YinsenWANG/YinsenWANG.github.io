import { replayGesture } from "./gesture-replay-v11.mjs";
import { fetchDemoMedia, DEMO_MEDIA_VERSION } from "./demo-media.mjs";
import {
  loadCheckpoint,
  clearCheckpoint,
  saveCheckpoint,
  restoreCheckpoint,
} from "./checkpoint.mjs";
import { loadBlogPages, hasBlogPaint } from "./blog-pages.mjs";
import createEngine from "./m8-engine.mjs";
import { M8Board, verifyRom } from "./board.mjs";
import { smoke } from "./smoke.mjs";
import { loopbackHub } from "./loopback.mjs";
import {
  DESKTOP_SHA,
  DESKTOP_BODY_SHA,
  bodies,
  cropBody,
  cropDesktopBody,
  sha,
} from "./proof.mjs";
import { installTouch, observeTouch } from "./touch.mjs";
import { installHome, observeHome } from "./home-key.mjs";
let liveBlogVisible = false;
let busy = false,
  b,
  hub,
  touch,
  homeTxn = null,
  t0 = 0,
  awaitingDesktop = false,
  desktopProof = null;
const send = (type, data) => self.postMessage({ type, ...data });
const log = (...values) => send("log", { text: values.join(" ") });
const rest = () => new Promise(r => setTimeout(r, 0));
function frame(f) {
  if (
    awaitingDesktop &&
    b?.shell &&
    f.j === 1 &&
    f.mode === 5 &&
    f.w === 720 &&
    f.h === 480
  )
    sha(f.bytes).then(h => {
      if (!desktopProof && h === DESKTOP_SHA)
        desktopProof = {
          ticks: f.ticks,
          sha: h,
          wallSeconds: (performance.now() - t0) / 1000,
        };
    });
  const home = homeTxn;
  if (home && f.ticks >= home.started) {
    const body = cropDesktopBody(f);
    if (body) {
      home.frameTick = f.ticks;
      sha(body).then(h => {
        if (home === homeTxn && f.ticks === home.frameTick)
          home.desktopProof =
            h === DESKTOP_BODY_SHA
              ? { ticks: f.ticks, sha: h, win: f.j, pa: f.pa }
              : null;
      });
    }
  }
  const tx = hub?.current;
  if (
    tx?.live &&
    tx.readTick &&
    !tx.paintProof &&
    f.ticks >= tx.readTick &&
    hasBlogPaint(f, tx.page)
  )
    tx.paintProof = { ticks: f.ticks, marker: tx.page };
  if (!tx?.live && tx?.readTick && f.ticks >= tx.readTick && !tx.paintProof) {
    const crop = cropBody(f);
    if (crop)
      sha(crop.out).then(h => {
        if (tx === hub.current && !tx.paintProof && h === bodies[tx.page]) {
          tx.paintProof = {
            ticks: f.ticks,
            anchor: crop.a,
            sha: h,
            win: f.j,
            pa: f.pa,
          };
          log(
            "HUB-PIXELS",
            f.ticks,
            tx.seq,
            tx.page,
            h,
            "matches native RGB565 body"
          );
        }
      });
  }
  self.postMessage({ type: "frame", ...f }, [f.bytes.buffer]);
}
function status() {
  send("status", {
    ticks: b.ticks,
    elapsed: (performance.now() - t0) / 1000,
    shell: !!b.shell,
  });
}
async function coldDesktop(limit) {
  awaitingDesktop = true;
  while (b.running && b.ticks < limit && (!desktopProof || !b.shellUIReady)) {
    b.advance(limit, 250);
    await rest();
    status();
  }
  awaitingDesktop = false;
  if (!b.running || !desktopProof || !b.shellUIReady)
    throw Error("尚未验证原版桌面，已停止本次启动。");
  desktopProof.readyTicks = b.ticks;
  desktopProof.readyWallSeconds = (performance.now() - t0) / 1000;
}
async function hardwareHome() {
  const hw = b.homeKey || installHome(b);
  const press = hw.begin();
  if (!press) throw Error("原版 M 键正在处理上一次按下");
  homeTxn = press;
  const limit = b.ticks + 4800;
  while (b.running && b.ticks < limit) {
    b.advance(limit, 250);
    await rest();
    status();
    if (
      press.released !== null &&
      press.desktopProof &&
      hw.events.length &&
      b.ticks >= Math.max(press.released, press.desktopProof.ticks) + 160
    )
      break;
  }
  homeTxn = null;
  if (!b.running) throw Error("原版系统处理 M 键时停止，请重新启动。");
  const info = {
    id: press.id,
    started: press.started,
    released: press.released,
    ticks: b.ticks,
    events: hw.events,
    desktopProof: press.desktopProof || null,
    returned: !!(press.desktopProof && hw.events.length),
  };
  if (info.returned) liveBlogVisible = false;
  log("HOME-RESULT", JSON.stringify(info));
  send("home", { info });
}
async function localTap(tap) {
  const limit = b.ticks + 3000;
  while (b.running && b.ticks < limit) {
    b.advance(limit, 250);
    await rest();
    status();
  }
  if (!b.running) throw Error("原版系统处理触摸时停止，请重新启动。");
  send("tap", {
    info: {
      ...tap,
      hardwareReads: touch.reads,
      events: touch.events,
      ticks: b.ticks,
    },
  });
}
async function pump(tx, limit, tap = null) {
  const started = performance.now();
  while (b.running && b.ticks < limit) {
    b.advance(limit, 250);
    await rest();
    status();
    if (tap && !tx.page && b.ticks >= tap.started + 2900 && hub.endPassive())
      break;
    if (tx.error) break;
    // Once matching page pixels and the guest's title have both arrived,
    // wait two VSYNC periods. Between clicks the VM remains idle/paused.
    if (
      hub.idle &&
      tx.readTick &&
      tx.paintProof &&
      tx.titleTick &&
      b.ticks >=
        Math.max(tx.paintProof?.ticks || 0, tx.titleTick) + (tx.live ? 300 : 32)
    )
      break;
  }
  if (tap && !tx.page && hub.endPassive()) {
    send("tap", {
      info: {
        ...tap,
        hardwareReads: touch.reads,
        events: touch.events,
        ticks: b.ticks,
      },
    });
    return;
  }
  if (tap)
    send("tap-proof", {
      info: {
        ...tap,
        hardwareReads: touch.reads,
        events: touch.events,
        ticks: b.ticks,
        page: tx.page || null,
      },
    });
  if (
    tx.live &&
    b.running &&
    hub.idle &&
    (!tx.readTick || !tx.paintProof || !tx.titleTick)
  ) {
    send("browse-error", { text: "原版 Opera 没有显示实时页面，请重试。" });
    return;
  }
  if (!b.running || tx.error || !tx.readTick || !hub.idle) {
    send("broken", {
      page: tx.page,
      text: tx.error || "没有收到并验证来宾机内的 HTTP 响应，需要重新冷启动。",
      ticks: b.ticks,
    });
    return;
  }
  const info = {
    id: tx.seq,
    page: tx.page,
    target: tx.target,
    source: tx.source,
    got: tx.getTick,
    read: tx.readTick,
    title: tx.titleTick || null,
    requestBytes: tx.receivedBytes,
    responseBytes: tx.actual.length,
    live: !!tx.live,
    paintProof: tx.paintProof || null,
    at: b.ticks,
    wallSeconds: (performance.now() - started) / 1000,
  };
  liveBlogVisible = !!(
    tx.live &&
    tx.paintProof &&
    ["blog", "blogLatest"].includes(tx.page)
  );
  log("HUB-VIEW", JSON.stringify(info));
  send("page", { info });
}
self.onmessage = async ({ data }) => {
  if (busy) return;
  if (
    ["navigate", "touch", "home", "touch-path"].includes(data.mode) &&
    !hub?.idle
  )
    return;
  busy = true;
  try {
    if (data.mode === "touch-path") {
      if (!touch) touch = installTouch(b);
      const info = await replayGesture(b, touch, data.path, async limit => {
        while (b.running && b.ticks < limit) {
          b.advance(limit, 250);
          await rest();
        }
        if (!b.running) throw Error("原版系统处理拖动时停止，请重新启动。");
      });
      send("touch-path", { info });
      return;
    }
    if (data.mode === "home") {
      send("stage", { text: "正在短按原版机身 M 键" });
      await hardwareHome();
      return;
    }
    if (data.mode === "touch") {
      if (liveBlogVisible && ["blog", "blogLatest"].includes(hub.current?.page))
        b.liveLinkQuantum = 32000;
      if (!touch) touch = installTouch(b);
      const tap = touch.begin(data.x, data.y);
      if (!tap) throw Error("坐标超出画面或已经有触摸事件");
      const tx = hub.beginPassive();
      send("pending", { page: null });
      if (tx) await pump(tx, b.ticks + 12000, tap);
      else await localTap(tap);
      return;
    }
    if (data.mode === "navigate") {
      if (data.page === "blog") {
        send("stage", { text: "正在获取博客最新文章" });
        try {
          hub.setBlogPages(await loadBlogPages());
        } catch (e) {
          send("browse-error", { text: String(e) });
          return;
        }
      }
      const tx = hub.begin(data.page, "external-ui-button");
      if (!tx) throw Error("Unknown or busy local page");
      send("pending", { page: tx.page });
      await pump(tx, Math.max(76000, b.ticks + 12000));
      return;
    }
    if (data.mode === "smoke") {
      const m = await createEngine({ print: log, printErr: log });
      smoke(m, log);
      send("smoke", { passed: true });
      return;
    }
    if (data.mode !== "boot" || !(data.rom instanceof ArrayBuffer))
      throw Error("Invalid boot request");
    const bootStarted = performance.now();
    send("stage", { text: "正在核对原版固件" });
    let raw = new Uint8Array(data.rom);
    data.rom = null;
    // I/O and hashing don't depend on one another. Hold all results outside
    // the emulated machine until cryptographic verification has succeeded.
    const media = fetchDemoMedia().then(
      fixtures => ({ fixtures, mediaVersion: DEMO_MEDIA_VERSION }),
      error => {
        log("DEMO-MEDIA-SKIPPED", String(error));
        return { fixtures: null, mediaVersion: "missing" };
      }
    );
    const saved = data.fast
      ? loadCheckpoint().then(
          record => ({ record }),
          error => ({ error })
        )
      : null;
    let [m, rom, { fixtures, mediaVersion }] = await Promise.all([
      createEngine({ print: log, printErr: log }),
      verifyRom(raw),
      media,
    ]);
    log("ROM-SHA", rom);
    const init = () => {
      b = new M8Board(m, { log, ticklen: 125000, frame });
      b.demoMedia = fixtures;
      b.init(raw);
      b.demoMedia = null;
      observeTouch(b);
      observeHome(b);
      hub = loopbackHub(b);
    };
    t0 = performance.now();
    init();
    let generation = null,
      allowSave = !!data.fast && !!fixtures;
    if (data.fast && fixtures) {
      try {
        const result = await saved;
        if (result.error) throw result.error;
        const checkpoint = result.record;
        generation = checkpoint.generation ?? null;
        if (checkpoint.schema) {
          send("stage", { text: "正在恢复本机的原版桌面快照" });
          await restoreCheckpoint(b, checkpoint, rom, mediaVersion);
          awaitingDesktop = true;
          b.sampleFrame(true);
          for (let tries = 0; !desktopProof && tries < 40; tries++)
            await rest();
          awaitingDesktop = false;
          if (!desktopProof) throw Error("启动快照的原版桌面校验失败");
          desktopProof.readyTicks = b.ticks;
          desktopProof.readyWallSeconds = (performance.now() - t0) / 1000;
          desktopProof.method = "resumed";
        }
      } catch (error) {
        // Restore may already have modified guest memory; restart from verified ROM.
        log("CHECKPOINT-FALLBACK", String(error));
        try {
          await clearCheckpoint();
          generation = (await loadCheckpoint()).generation;
        } catch {
          allowSave = false;
        }
        awaitingDesktop = false;
        desktopProof = null;
        b = null;
        hub = null;
        m = null;
        m = await createEngine({ print: log, printErr: log });
        init();
      }
    }
    if (!desktopProof) {
      const baseline = allowSave ? b.localFlash.slice() : null;
      await coldDesktop(76000);
      desktopProof.method = "cold";
      if (allowSave) {
        send("stage", { text: "原版桌面已就绪，正在保存本机启动快照" });
        try {
          const bytes = await saveCheckpoint(
            b,
            raw,
            rom,
            baseline,
            desktopProof,
            generation,
            mediaVersion
          );
          send("checkpoint", { saved: true, bytes });
        } catch (error) {
          log("CHECKPOINT-SAVE-SKIPPED", String(error));
        }
      }
    }
    desktopProof.interactiveWallSeconds = (performance.now() - t0) / 1000;
    desktopProof.workerEndToEndSeconds =
      (performance.now() - bootStarted) / 1000;
    raw = null;
    log("DESKTOP-READY", JSON.stringify(desktopProof), "original MiniOneShell");
    send("desktop", { info: desktopProof });
  } catch (e) {
    send("error", { text: String(e), stack: e.stack || "" });
  } finally {
    if (b?.liveLinkQuantum) {
      b.liveLinkQuantum = 0;
      // Unexpired short quantum is discarded; pending IRQ preemption remains.
      if (!b.pending.size && b.m._m8_phase() < b.ticklen) b.m._m8_setphase(0);
    }
    busy = false;
  }
};
