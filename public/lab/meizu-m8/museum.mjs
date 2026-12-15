const index = document.querySelector(".app-index");
index?.addEventListener("click", event => {
  const a = event.target.closest('a[href^="#app-"]');
  if (!a) return;
  index.querySelector("[aria-current]")?.removeAttribute("aria-current");
  a.setAttribute("aria-current", "true");
});
