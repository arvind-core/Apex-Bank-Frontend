import { useEffect, useState } from "react";

export const monotonic = () => performance.now();
const sample = () => ({ mono: monotonic(), wall: Date.now() });

export function useClock(monotonicDeadline = 0, wallDeadline = 0, step = 250) {
  const [clock, setClock] = useState(sample);
  useEffect(() => {
    if (!monotonicDeadline && !wallDeadline) return;
    let timer;
    const update = () => {
      clearTimeout(timer);
      const now = sample();
      setClock(now);
      const next = Math.min(
        monotonicDeadline > now.mono ? monotonicDeadline - now.mono : Infinity,
        wallDeadline > now.wall ? wallDeadline - now.wall : Infinity,
      );
      if (Number.isFinite(next))
        timer = setTimeout(update, Math.min(next, step));
    };
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("pageshow", update);
    window.addEventListener("focus", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("pageshow", update);
      window.removeEventListener("focus", update);
    };
  }, [monotonicDeadline, wallDeadline, step]);
  return clock;
}
