import { useEffect, useState } from "react";
import { monotonic } from "./challenge";

const sample = () => ({ mono: monotonic(), wall: Date.now() });

export function useClock(monotonicDeadline = 0, wallDeadline = 0) {
  const [clock, setClock] = useState(sample);
  useEffect(() => {
    if (!monotonicDeadline && !wallDeadline) return;
    let timer;
    const update = () => {
      clearTimeout(timer);
      const now = sample();
      setClock(now);
      const remaining = Math.max(
        monotonicDeadline - now.mono,
        wallDeadline - now.wall,
      );
      if (remaining > 0) timer = setTimeout(update, Math.min(remaining, 250));
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [monotonicDeadline, wallDeadline]);
  return clock;
}
