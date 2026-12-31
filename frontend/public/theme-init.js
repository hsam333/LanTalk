// Runs before the first paint, from a file (the CSP forbids inline scripts),
// so a dark window never flashes light. settings.tsx applies the same keys.
(function () {
  try {
    var root = document.documentElement,
      get = function (key, fallback) {
        return localStorage.getItem(key) || fallback;
      },
      theme = get("theme", "light");
    root.dataset.theme =
      theme === "system"
        ? matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light"
        : theme;
    root.dataset.density = get("density", "normal");
    root.dataset.reduce = get("motion", "no");
  } catch (e) {}
})();
