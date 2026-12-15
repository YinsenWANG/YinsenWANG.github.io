const root = document.documentElement;
root.classList.add("js");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const reveal = [...document.querySelectorAll(".reveal")];
if ("IntersectionObserver" in window && !reduced.matches) {
  const show = new IntersectionObserver(
    entries =>
      entries.forEach(e => {
        if (e.isIntersecting) {
          e.target.classList.add("seen");
          show.unobserve(e.target);
        }
      }),
    { threshold: 0.12 }
  );
  reveal.forEach(x => show.observe(x));
} else reveal.forEach(e => e.classList.add("seen"));

const hero = document.querySelector(".hero"),
  design = document.querySelector(".design"),
  angle = document.querySelector("#angleLabel");
const norm = n => Math.min(1, Math.max(0, n));
let pending = false;
function renderScroll() {
  pending = false;
  const h = hero.getBoundingClientRect();
  root.classList.toggle(
    "nav-shown",
    h.bottom < Math.min(innerHeight * 0.58, 475)
  );
  if (reduced.matches) return;
  hero.style.setProperty(
    "--hero-progress",
    norm(-h.top / Math.max(1, h.height)).toFixed(3)
  );
  if (!design || !angle) return;
  const d = design.getBoundingClientRect(),
    t = norm((48 - d.top) / Math.max(1, d.height - innerHeight));
  design.style.setProperty("--design-rz", `${(-13 + 27 * t).toFixed(1)}deg`);
  design.style.setProperty("--design-shift", `${(10 + 106 * t).toFixed(1)}px`);
  design.style.setProperty("--design-back", String(0.1 + 0.9 * t));
  angle.textContent =
    t < 0.37 ? "正面轮廓" : t < 0.72 ? "前后叠映" : "正面与背面";
}
function scroll() {
  if (!pending) {
    pending = true;
    requestAnimationFrame(renderScroll);
  }
}
window.addEventListener("scroll", scroll, { passive: true });
window.addEventListener("resize", scroll, { passive: true });
reduced.addEventListener("change", scroll);
scroll();

const rail = document.querySelector("#rail"),
  cards = [...rail.children],
  dots = [...document.querySelector("#railDots").children],
  play = document.querySelector("#railPlay");
let active = 0,
  run = !reduced.matches,
  visible = false,
  over = false,
  focusing = false,
  timer;
const start = i => cards[i].offsetLeft - cards[0].offsetLeft;
function position() {
  active = cards.reduce(
    (best, c, i) =>
      Math.abs(start(i) - rail.scrollLeft) <
      Math.abs(start(best) - rail.scrollLeft)
        ? i
        : best,
    0
  );
  dots.forEach((d, i) => {
    if (i === active) d.setAttribute("aria-current", "true");
    else d.removeAttribute("aria-current");
  });
}
function select(i) {
  const next = (i + dots.length) % dots.length;
  rail.scrollTo({
    left: start(next),
    behavior: reduced.matches ? "instant" : "smooth",
  });
}
function queue() {
  clearTimeout(timer);
  if (run && visible && !over && !focusing && !document.hidden)
    timer = setTimeout(() => {
      select(active + 1);
      queue();
    }, 5700);
}
function mode(on) {
  run = on;
  play.setAttribute("aria-label", on ? "暂停自动轮播" : "播放自动轮播");
  play.firstElementChild.textContent = on ? "Ⅱ" : "▶";
  queue();
}
dots.forEach((d, i) =>
  d.addEventListener("click", () => {
    select(i);
    queue();
  })
);
rail.addEventListener("scroll", position, { passive: true });
rail.addEventListener("keydown", e => {
  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    e.preventDefault();
    select(active + (e.key === "ArrowRight" ? 1 : -1));
    queue();
  }
});
const zone = document.querySelector(".highlights");
new IntersectionObserver(
  ([e]) => {
    visible = e.isIntersecting;
    queue();
  },
  { threshold: 0.38 }
).observe(rail);
zone.addEventListener("pointerenter", () => {
  over = true;
  queue();
});
zone.addEventListener("pointerleave", () => {
  over = false;
  queue();
});
zone.addEventListener("focusin", () => {
  focusing = true;
  queue();
});
zone.addEventListener("focusout", e => {
  if (!zone.contains(e.relatedTarget)) {
    focusing = false;
    queue();
  }
});
document.addEventListener("visibilitychange", queue);
play.addEventListener("click", () => mode(!run));
reduced.addEventListener("change", () => mode(!reduced.matches));
window.addEventListener("resize", position, { passive: true });
position();
mode(run);
for (const a of document.querySelectorAll('a[href="#experience"]'))
  a.addEventListener("click", () =>
    document.querySelector("#experience-title").focus({ preventScroll: true })
  );
