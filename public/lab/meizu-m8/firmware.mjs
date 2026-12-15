export const zipSize = 79830763,
  romSize = 112454935;
export const zipHash =
  "f92264d0db3a8bc5f78ba35a0af1c44ba60b144e2f15d3bd1ef89ea2b4cf3220";
export const romHash =
  "1861e78c809e4d1f7c425c3df3323b182bef0bc213932921550d2861afc70702";
const name = "xip.bin";
export const officialPath = "/Firmware/M8/xip_0.9.9.23.zip";
export async function digest(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), n =>
    n.toString(16).padStart(2, "0")
  ).join("");
}
async function readExact(stream, size, progress) {
  const reader = stream.getReader(),
    bytes = new Uint8Array(size);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > size - offset) throw Error("文件超过预期大小");
      bytes.set(value, offset);
      offset += value.length;
      progress?.(offset, size);
    }
    if (offset !== size) throw Error("文件未下载完整");
    return bytes;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export async function openOfficialZip(bytes) {
  if (bytes.length !== zipSize || (await digest(bytes)) !== zipHash)
    throw Error("官方 ZIP 校验失败");
  if (typeof DecompressionStream === "undefined")
    throw Error("当前浏览器不支持解压");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = n => v.getUint16(n, true),
    u32 = n => v.getUint32(n, true);
  // The only accepted archive has a verified local header for xip.bin and one deflate member.
  const start = 30 + u16(26) + u16(28),
    size = u32(18);
  if (
    u32(0) !== 0x04034b50 ||
    u16(6) & 9 ||
    u16(8) !== 8 ||
    u32(22) !== romSize ||
    start + size > bytes.length ||
    new TextDecoder().decode(bytes.subarray(30, 30 + u16(26))) !== name
  )
    throw Error("官方 ZIP 结构与预期不符");
  const stream = new Blob([bytes.subarray(start, start + size)])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const rom = await readExact(stream, romSize);
  if ((await digest(rom)) !== romHash) throw Error("固件校验失败");
  return rom;
}
export async function downloadOfficialZip(signal, progress) {
  const blogHosts = new Set([
    "yinsen.im",
    "www.yinsen.im",
    "yinsenwang.github.io",
  ]);
  const resolver = blogHosts.has(location.hostname)
    ? "https://meizu-m8-reboot.yinsenwang.chatgpt.site/api/firmware-link"
    : "./api/firmware-link";
  const l = await fetch(resolver, {
    signal,
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (!l.ok) throw Error("魅族下载链接暂不可用");
  const u = new URL((await l.json()).url);
  if (
    u.origin !== "https://download.meizu.com" ||
    u.pathname !== officialPath ||
    !u.searchParams.has("auth_key")
  )
    throw Error("下载地址不是预期的魅族官网地址");
  const z = await fetch(u, {
    signal,
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
  });
  if (!z.ok || !z.body) throw Error("魅族官方固件下载失败");
  return readExact(z.body, zipSize, progress);
}
