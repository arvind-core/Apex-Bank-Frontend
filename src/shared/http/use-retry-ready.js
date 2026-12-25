import { useEffect, useState } from "react";

export function useRetryReady(retryAt = 0) {
  const [time, setTime] = useState(() => Date.now());
  useEffect(() => {
    const delay = retryAt - Date.now();
    if (retryAt <= time) return;
    const timeout = setTimeout(
      () => setTime(Date.now()),
      Math.max(0, Math.min(delay, 2_147_483_647)),
    );
    return () => clearTimeout(timeout);
  }, [retryAt, time]);
  return retryAt <= time;
}
