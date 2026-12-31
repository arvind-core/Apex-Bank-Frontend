import { useSyncExternalStore } from "react";

const online = () => navigator.onLine !== false;

function subscribe(change) {
  window.addEventListener("online", change);
  window.addEventListener("offline", change);
  return () => {
    window.removeEventListener("online", change);
    window.removeEventListener("offline", change);
  };
}

export function useOnline() {
  return useSyncExternalStore(subscribe, online);
}
