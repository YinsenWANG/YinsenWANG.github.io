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
  boot = byId("boot"),
  rom = byId("rom"),
  online = byId("online-boot"),
  pick = byId("pick-local"),
  progress = byId("download-progress");
const retain = byId("retain-firmware"),
  remove = byId("remove-firmware");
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
async function launch(bytes) {
  const dt = new DataTransfer();
  dt.items.add(
    new File([bytes], "xip.bin", { type: "application/octet-stream" })
  );
  rom.files = dt.files;
  rom.dispatchEvent(new Event("change", { bubbles: true }));
  boot.click();
}
async function start(job) {
  if (busy) return;
  busy = true;
  online.disabled = true;
  pick.disabled = true;
  try {
    await launch(await job());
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
    progress.hidden = true;
    pick.value = "";
  }
}
online.addEventListener("click", () =>
  start(async () => {
    if (retain?.checked) {
      show("正在检查本机固件缓存…");
      try {
        const blob = await loadSavedFirmware();
        if (blob instanceof Blob && blob.size === romSize) {
          const saved = new Uint8Array(await blob.arrayBuffer());
          if ((await digest(saved)) === romHash) {
            if (remove) remove.hidden = false;
            return saved;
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
    return verified;
  })
);
pick.addEventListener("change", () => {
  const f = pick.files[0];
  if (!f) return;
  start(async () => {
    if (f.size !== romSize && f.size !== zipSize)
      throw Error("不识别的固件，请选择官方 V0.9.9.23 的 ZIP 或 xip.bin");
    show("正在读取并校验本机文件…");
    const b = new Uint8Array(await f.arrayBuffer());
    if (b.length === zipSize) return openOfficialZip(b);
    if ((await digest(b)) !== romHash) throw Error("xip.bin 校验失败");
    return b;
  });
});
for (const cta of document.querySelectorAll("[data-start-m8]"))
  cta.addEventListener("click", () => {
    if (!busy && byId("stop").disabled) online.click();
  });
