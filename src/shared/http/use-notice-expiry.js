import { useClock } from "@/shared/verification/clock";

export function useNoticeTime(
  { serverAt, observedAt, observedWall } = {},
  items,
  boundary,
) {
  const duration =
    items?.length && Number.isFinite(serverAt)
      ? boundary(...items.map((item) => Date.parse(item.validUntil))) -
        serverAt -
        1000
      : null;
  const monoDeadline = duration === null ? 0 : observedAt + duration;
  const wallDeadline = duration === null ? 0 : observedWall + duration;
  const time = useClock(monoDeadline, wallDeadline, 1000);
  return duration === null
    ? -Infinity
    : serverAt +
        1000 +
        Math.max(time.mono - observedAt, time.wall - observedWall, 0);
}

export function useNoticeExpiry(clock, items) {
  const bankTime = useNoticeTime(clock, items, Math.min);
  return Boolean(
    items?.some((item) => Date.parse(item.validUntil) <= bankTime),
  );
}
