const key = "apex-theme";
const valid = (value) =>
  ["dark", "light", "system"].includes(value) ? value : "dark";

export function createTheme(browser = window) {
  const media = browser.matchMedia("(prefers-color-scheme: light)");
  const listeners = new Set();
  let preference;
  try {
    preference = valid(browser.localStorage.getItem(key));
  } catch {
    preference = "dark";
  }
  function apply() {
    browser.document.documentElement.dataset.theme =
      preference === "system" ? (media.matches ? "light" : "dark") : preference;
  }
  function update(value) {
    preference = valid(value);
    apply();
    listeners.forEach((listener) => listener());
  }
  function onStorage(event) {
    if (event.key === key || event.key === null) update(event.newValue);
  }
  function onMedia() {
    if (preference === "system") apply();
  }
  media.addEventListener("change", onMedia);
  browser.addEventListener("storage", onStorage);
  apply();
  return {
    get: () => preference,
    set(value) {
      update(value);
      try {
        browser.localStorage.setItem(key, preference);
      } catch {
        // The selected mode still works for this page.
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      media.removeEventListener("change", onMedia);
      browser.removeEventListener("storage", onStorage);
    },
  };
}
