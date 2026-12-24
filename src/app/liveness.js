const marker = "apex-liveness";
export function createLivenessProbe(browser = window) {
  let attempted = false;
  return () => {
    if (attempted) return;
    attempted = true;
    try {
      if (browser.sessionStorage.getItem(marker)) return;
      browser.sessionStorage.setItem(marker, "1");
    } catch {
      // The per-instance marker covers blocked session storage.
    }
    void Promise.resolve()
      .then(() =>
        browser.fetch("/actuator/health/liveness", {
          credentials: "omit",
          cache: "no-store",
        }),
      )
      .catch(() => {});
  };
}
