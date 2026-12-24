const channelName = "apex-session-invalidation";
const markerKey = "apex-session-state";
const restorationKey = "apex-restoration-state";
const invalid = Object.freeze({ id: "", blocked: true, readable: false });
const initial = Object.freeze({ id: "", blocked: false, readable: true });

function decode(raw) {
  if (raw === null) return initial;
  try {
    const event = JSON.parse(raw);
    if (
      typeof event.blocked === "boolean" &&
      typeof event.id === "string" &&
      /^[a-f0-9-]{36}$/i.test(event.id)
    ) {
      return { id: event.id, blocked: event.blocked, readable: true };
    }
  } catch {
    // Treat ambiguous coordination state as blocked.
  }
  return invalid;
}

export function createTabCoordination(browser = window) {
  let channel;
  try {
    channel = new browser.BroadcastChannel(channelName);
  } catch {
    // A storage event provides the fallback.
  }
  const listeners = new Set();
  let storageFailed = false;
  let fallbackBlock = null;
  const read = () => {
    if (storageFailed) return invalid;
    try {
      return decode(browser.localStorage.getItem(markerKey));
    } catch {
      return invalid;
    }
  };
  let observed = read();
  function onChange() {
    const current = read();
    if (
      current.id !== observed.id ||
      current.readable !== observed.readable ||
      current.blocked !== observed.blocked
    ) {
      observed = current;
      listeners.forEach((listener) => listener(current));
    }
  }
  function onStorage(event) {
    if (event.key === markerKey || event.key === null) onChange();
  }
  function onMessage(event) {
    if (event.data === "unavailable") {
      storageFailed = true;
      rememberRestorationBlock("blocked");
    }
    onChange();
  }
  function rememberRestorationBlock(status) {
    fallbackBlock = status;
    try {
      if (status) browser.sessionStorage.setItem(restorationKey, status);
      else browser.sessionStorage.removeItem(restorationKey);
    } catch {
      // The in-memory block still applies for the lifetime of this page.
    }
  }
  channel?.addEventListener("message", onMessage);
  browser.addEventListener("storage", onStorage);
  return {
    read,
    rememberRestorationBlock,
    restorationBlock() {
      try {
        return browser.sessionStorage.getItem(restorationKey) ?? fallbackBlock;
      } catch {
        return fallbackBlock;
      }
    },
    write(blocked) {
      try {
        const event = { id: browser.crypto.randomUUID(), blocked };
        browser.localStorage.setItem(markerKey, JSON.stringify(event));
        storageFailed = false;
        observed = { ...event, readable: true };
        try {
          channel?.postMessage("invalidate");
        } catch {
          // The durable marker still notifies storage listeners.
        }
        return observed;
      } catch {
        storageFailed = true;
        try {
          channel?.postMessage("unavailable");
        } catch {
          // Current-tab protection still applies.
        }
        return invalid;
      }
    },
    async lock(task) {
      if (!browser.navigator.locks || !read().readable) return undefined;
      return browser.navigator.locks.request(channelName, task);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      channel?.close();
      browser.removeEventListener("storage", onStorage);
      listeners.clear();
    },
  };
}
