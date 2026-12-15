export const DESKTOP_SHA =
  "912e5af6b3595be34c9c3e3a97e1deaa1fc10fe5587d01f53d4665bb54d9a746";
/* SHA-256 of a 480×200 visible body crop, derived from the previous native
 * 0.9.9.23 run. The crop excludes the changing status/address/tool bars. */
export const bodies = Object.freeze({
  home: "820936c5fc8b8bb0dbd07ff9b7adaffb490488a7760daa5c14d71abfbf94c141",
  news: "d5a2ea74d0c69cc788827adf2c81ff99c9b161e874277333874fe4f979f6ae18",
  calendar: "8c8a236672be74ae91cc8e80cddf5730f167476012c67ae90d2d741ac5be2741",
  help: "2413ac2e40f8cf6194ac05335017d307e68c0bd13a1e13298e42547e38ac9be0",
});
export function cropBody(f) {
  if (
    f.j !== 1 ||
    f.mode !== 5 ||
    f.w !== 720 ||
    f.h !== 480 ||
    f.stride !== 1440
  )
    return null;
  const raw = new DataView(
      f.bytes.buffer,
      f.bytes.byteOffset,
      f.bytes.byteLength
    ),
    out = new Uint8Array(480 * 200 * 2),
    dest = new DataView(out.buffer);
  // FIMD native scan is 720×480, portrait is the clockwise rotation.
  const px = (x, y) => raw.getUint16((f.h - 1 - x) * f.stride + 2 * y, true);
  const a = 60;
  for (let y = 0; y < 200; y++)
    for (let x = 0; x < 480; x++)
      dest.setUint16(2 * (y * 480 + x), px(x, a + 6 + y), true);
  return { a, out };
}
export async function sha(buf) {
  const x = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
  return Array.from(x, c => c.toString(16).padStart(2, "0")).join("");
}

// Main original MiniOneShell canvas without the time/network strip or dock.
export const DESKTOP_BODY_SHA =
  "5f7c10159944a7ad5882e16159ab5ad6b3606cb1172b991638f847c13d8f44f6";
export function cropDesktopBody(f) {
  if (
    f.j !== 1 ||
    f.mode !== 5 ||
    f.w !== 720 ||
    f.h !== 480 ||
    f.stride !== 1440
  )
    return null;
  const raster = new Uint16Array(
    f.bytes.buffer,
    f.bytes.byteOffset,
    f.bytes.byteLength / 2
  );
  const out = new Uint16Array(480 * 614);
  for (let y = 0; y < 614; y++)
    for (let x = 0; x < 480; x++)
      out[y * 480 + x] = raster[(479 - x) * 720 + y + 36];
  return new Uint8Array(out.buffer);
}
