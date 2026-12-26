import { useEffect, useState } from "react";
import { monotonic } from "@/shared/verification/clock";

const sample = () => ({ wall: Date.now(), mono: monotonic() });

export function useClosureClock(deadlines) {
  const schedule = JSON.stringify(deadlines);
  const [now, setNow] = useState(sample);
  useEffect(() => {
    const ends = JSON.parse(schedule);
    let timeout;
    const update = () => {
      clearTimeout(timeout);
      const clock = sample();
      setNow(clock);
      const delay = Math.min(
        ...ends
          .flatMap((end) => [end.wall - clock.wall, end.mono - clock.mono])
          .filter((remaining) => remaining > 0),
      );
      if (Number.isFinite(delay))
        timeout = setTimeout(update, Math.min(delay, 2_147_483_647));
    };
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("pageshow", update);
    window.addEventListener("focus", update);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("pageshow", update);
      window.removeEventListener("focus", update);
    };
  }, [schedule]);
  return now;
}
