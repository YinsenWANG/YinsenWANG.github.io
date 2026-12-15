const escape = s =>
  s.replace(
    /[&<>"']/g,
    c =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]
  );
const enc = new TextEncoder();
function clip(input, maxChars, maxBytes) {
  let s = "",
    used = 0,
    count = 0;
  for (const ch of input) {
    const token = escape(ch),
      n = enc.encode(token).length;
    if (count >= maxChars || used + n > maxBytes - 3) return s + "…";
    s += token;
    used += n;
    count++;
  }
  return s;
}
const indexPath = "/yinsen-blog",
  articlePath = "/yinsen-blog/latest";
const page = (path, title, body) => ({
  path,
  title,
  live: true,
  html: `<!doctype html><html><head><title>${title}</title><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="padding:28px 14px;font-size:21px;background:${path === indexPath ? "#f8d880" : "#80d8f8"};color:#39260e">${body}</body></html>`,
});
export function createBlogPages(data) {
  if (typeof data?.title !== "string" || typeof data.description !== "string")
    throw Error("无效的博客内容");
  const headline = clip(data.title, 58, 155),
    summary = clip(data.description, 120, 300);
  const inside = (href, label) => `<p><a href="${href}">${label}</a></p>`;
  const pages = {
    blog: page(
      indexPath,
      "YINSEN BLOG LIVE",
      `<h2>YINSEN BLOG</h2><p>实时博客 · 最新文章</p>${inside(articlePath, headline)}`
    ),
    blogLatest: page(
      articlePath,
      "YINSEN BLOG LATEST",
      `<h3>${headline}</h3><p>${summary}</p>${inside(indexPath, "返回博客")}`
    ),
  };
  if (Object.values(pages).some(p => enc.encode(p.html).length > 850))
    throw Error("博客内容超出模拟浏览器页长");
  return pages;
}
export async function loadBlogPages() {
  const onBlog = [
    "yinsen.im",
    "www.yinsen.im",
    "yinsenwang.github.io",
  ].includes(location.hostname);
  const url = onBlog
    ? "https://meizu-m8-reboot.yinsenwang.chatgpt.site/api/blog-latest"
    : "/api/blog-latest";
  const r = await fetch(url, {
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw Error("实时博客暂时不可用");
  return createBlogPages(await r.json());
}
// A distinct background in each live document confirms actual native LCD paint.
export function hasBlogPaint(f, key) {
  if (
    f.j !== 1 ||
    f.mode !== 5 ||
    f.w !== 720 ||
    f.h !== 480 ||
    f.stride !== 1440
  )
    return false;
  const rgb = key === "blog" ? [248, 216, 128] : [128, 216, 248];
  const marker = ((rgb[0] >> 3) << 11) | ((rgb[1] >> 2) << 5) | (rgb[2] >> 3);
  const v = new DataView(
    f.bytes.buffer,
    f.bytes.byteOffset,
    f.bytes.byteLength
  );
  let hits = 0;
  for (let y = 82; y < 560; y += 12)
    for (let x = 9; x < 470; x += 12)
      if (
        v.getUint16((479 - x) * f.stride + 2 * y, true) === marker &&
        ++hits > 100
      )
        return true;
  return false;
}
