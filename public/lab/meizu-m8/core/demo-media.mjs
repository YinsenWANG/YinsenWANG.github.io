// Original small museum fixtures. Seed the emulated writable data disk before
// the guest mounts it; no changes to the original ROM or the OS/app binaries.
export const DEMO_MEDIA_VERSION = "still-and-track-1";
const specs = [
  [
    "PHOTO",
    "DAWN",
    "JPG",
    38263,
    "899e7f5b22c7f12c1b31acb97aab85603cdf8f095562c46e9f59ba314013bd98",
  ],
  [
    "PHOTO",
    "DUSK",
    "JPG",
    41259,
    "6a57fdbebe67df20374cf3e98b2ff8a9f2076fba591f384e52c254d7168ce0ee",
  ],
  [
    "MUSIC",
    "LIGHT",
    "MP3",
    96976,
    "cde2e3fcbf38037bab50aeb6be6e27d011b0c91d3becdae68bdeacdc23678902",
  ],
];
export async function fetchDemoMedia() {
  return Promise.all(
    specs.map(async ([folder, name, ext, size, digest]) => {
      const r = await fetch(
        new URL(`../media/${name}.${ext}`, import.meta.url),
        { signal: AbortSignal.timeout(6000), credentials: "same-origin" }
      );
      if (!r.ok) throw new Error(`Demo media HTTP ${r.status}`);
      const data = new Uint8Array(await r.arrayBuffer());
      if (data.length !== size) throw new Error("Invalid demo media size");
      const sha = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
        x => x.toString(16).padStart(2, "0")
      ).join("");
      if (sha !== digest) throw new Error("Invalid demo media checksum");
      return { folder, name, ext, data };
    })
  );
}
export function seedDemoMedia(image, partitionLba, files) {
  if (!files?.length) return;
  const v = new DataView(image.buffer, image.byteOffset, image.byteLength);
  const sector = 512,
    cluster = 2048,
    fat = partitionLba + 1,
    fatSectors = 100;
  const root = (fat + 2 * fatSectors) * sector,
    data = root + 512 * 32;
  let next = 2;
  const offset = n => data + (n - 2) * cluster;
  const chain = (a, b) => {
    for (const table of [fat, fat + fatSectors])
      v.setUint16(table * sector + a * 2, b, true);
  };
  const enc = new TextEncoder();
  function entry(off, name, ext, attrs, start, size) {
    image.set(enc.encode(name.padEnd(8, " ") + ext.padEnd(3, " ")), off);
    v.setUint8(off + 11, attrs);
    for (const p of [16, 18, 24])
      v.setUint16(off + p, ((2009 - 1980) << 9) | (2 << 5) | 18, true);
    v.setUint16(off + 26, start, true);
    v.setUint32(off + 28, size, true);
  }
  function longName(off, name, shortName) {
    let checksum = 0;
    for (const x of enc.encode(shortName))
      checksum = (((checksum & 1) << 7) + (checksum >>> 1) + x) & 255;
    image[off] = 0x41;
    image[off + 11] = 0x0f;
    image[off + 13] = checksum;
    const positions = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30];
    positions.forEach((p, i) =>
      v.setUint16(
        off + p,
        i < name.length ? name.charCodeAt(i) : i === name.length ? 0 : 0xffff,
        true
      )
    );
  }
  function dirAt(off, name, parent, long) {
    const c = next++;
    if (long) {
      longName(off, long, name.padEnd(8, " ") + "   ");
      off += 32;
    }
    entry(off, name, "", 0x10, c, 0);
    entry(offset(c), ".", "", 0x10, c, 0);
    entry(offset(c) + 32, "..", "", 0x10, parent, 0);
    chain(c, 0xffff);
    return { c, n: 2 };
  }
  const disk = dirAt(root, "DISK", 0);
  const folders = new Map();
  for (const { folder, name, ext, data: bytes } of files) {
    if (!folders.has(folder)) {
      const base = dirAt(offset(disk.c) + 32 * disk.n++, folder, disk.c);
      const target =
        folder === "PHOTO"
          ? dirAt(
              offset(base.c) + 32 * base.n,
              "PHOTOA~1",
              base.c,
              "Photo Album"
            )
          : base;
      folders.set(folder, target);
    }
    const dir = folders.get(folder),
      start = next,
      count = Math.ceil(bytes.length / cluster);
    entry(offset(dir.c) + 32 * dir.n++, name, ext, 0x20, start, bytes.length);
    for (let i = 0; i < count; i++, next++) {
      chain(next, i === count - 1 ? 0xffff : next + 1);
      image.set(bytes.subarray(i * cluster, (i + 1) * cluster), offset(next));
    }
  }
}
