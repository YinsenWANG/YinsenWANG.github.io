import { bootFirmware } from "./core/ui-buffered-v11.mjs";
import {
  loadSavedFirmware,
  saveFirmware,
  removeSavedFirmware,
} from "./firmware-cache.mjs";
import {
  openOfficialZip,
  downloadOfficialZip,
  digest,
  romHash,
  romSize,
  zipSize,
} from "./firmware.mjs";
const byId = id => document.getElementById(id);
const status = byId("status"),
  online = byId("online-boot"),
  pick = byId("pick-local"),
  progress = byId("download-progress");
const retain = byId("retain-firmware"),
  remove = byId("remove-firmware"),
  cold = byId("cold-boot-online"),
  stop = byId("stop");
let busy = false;
remove?.addEventListener("click", async () => {
  try {
    await removeSavedFirmware();
    remove.hidden = true;
    if (!busy && byId("stop").disabled) show("已清除本机固件缓存");
  } catch {
    if (!busy) show("无法清除缓存，请在浏览器设置中清除本站数据");
  }
});
retain?.addEventListener("change", () => {
  if (!retain.checked) remove?.click();
});
loadSavedFirmware()
  .then(blob => {
    if (remove) remove.hidden = !blob;
  })
  .catch(() => {});
function show(s) {
  status.textContent = s;
}
async function start(job, policy = "auto") {
  if (busy || !stop.disabled) {
    pick.value = "";
    return;
  }
  const intentAt = performance.now();
  busy = true;
  online.disabled = true;
  pick.disabled = true;
  if (cold) cold.disabled = true;
  const route = byId("startup-route");
  if (route) {
    route.hidden = false;
    route.textContent =
      policy === "cold"
        ? "本次从头启动，不读取或覆盖桌面快照。"
        : "将检查固件和本机桌面快照。";
  }
  try {
    const { bytes, source } = await job();
    if (bytes.byteOffset !== 0 || bytes.byteLength !== bytes.buffer.byteLength)
      throw Error("固件数据不完整");
    await bootFirmware(bytes.buffer, {
      startupPolicy: policy,
      firmwareSource: source,
      intentAt,
    });
  } catch (e) {
    show(
      (e instanceof Error && e.message !== "Failed to fetch"
        ? e.message
        : "无法连接到魅族官方下载") +
        "。请重试，或从官网下载 ZIP 后在下面选择文件。"
    );
  } finally {
    busy = false;
    online.disabled = false;
    pick.disabled = false;
    if (cold) cold.disabled = false;
    progress.hidden = true;
    pick.value = "";
  }
}
async function acquireOnline() {
  if (retain?.checked) {
    show("正在检查本机固件缓存…");
    try {
      const blob = await loadSavedFirmware();
      if (blob instanceof Blob && blob.size === romSize) {
        const saved = new Uint8Array(await blob.arrayBuffer());
        if ((await digest(saved)) === romHash) {
          if (remove) remove.hidden = false;
          return { bytes: saved, source: "firmware-cache" };
        }
        await removeSavedFirmware();
      }
    } catch {
      /* Dedicated/private browser may disable storage. Continue normally. */
    }
  }
  show("正在获取魅族官方下载链接…");
  progress.hidden = false;
  progress.value = 0;
  const zip = await downloadOfficialZip(
    AbortSignal.timeout(240_000),
    (n, total) => {
      progress.value = n / total;
      show("从魅族官网下载固件 · " + Math.floor((n / total) * 100) + "%");
    }
  );
  show("正在校验并解压原版固件…");
  const verified = await openOfficialZip(zip);
  if (retain?.checked)
    saveFirmware(new Blob([verified]))
      .then(() => {
        if (remove) remove.hidden = false;
      })
      .catch(() => {});
  return { bytes: verified, source: "official-download" };
}
online.addEventListener("click", () => start(acquireOnline));
cold?.addEventListener("click", () => start(acquireOnline, "cold"));
pick.addEventListener("change", () => {
  const f = pick.files[0];
  if (!f) return;
  start(async () => {
    if (f.size !== romSize && f.size !== zipSize)
      throw Error("不识别的固件，请选择官方 V0.9.9.23 的 ZIP 或 xip.bin");
    show("正在读取并校验本机文件…");
    const b = new Uint8Array(await f.arrayBuffer());
    if (b.length === zipSize)
      return { bytes: await openOfficialZip(b), source: "local-file" };
    if ((await digest(b)) !== romHash) throw Error("xip.bin 校验失败");
    return { bytes: b, source: "local-file" };
  });
});
for (const cta of document.querySelectorAll("[data-start-m8]"))
  cta.addEventListener("click", () => {
    if (!busy && byId("stop").disabled) online.click();
  });
