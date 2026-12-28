import {
  useSyncExternalStore,
  useEffect,
  useRef,
  useLayoutEffect,
} from "react";
import { useCustomer } from "./workspace-context";
import { useClock } from "@/shared/verification/clock";
import { live } from "@/shared/http/private-challenge";
export function useOperation(kind) {
  const { self } = useCustomer();
  const view = useSyncExternalStore(self.subscribe, self.get)[kind] ?? {};
  return { self, view };
}
export function useProfile() {
  const { avatar } = useCustomer();
  const state = useSyncExternalStore(avatar.subscribe, avatar.getProfile);
  useEffect(() => {
    void avatar.refresh();
  }, [avatar]);
  return {
    ...state,
    refetch: avatar.refresh,
    isFetching: state.loading,
    currentData: state.data,
  };
}
export function useScope() {
  const scope = useRef();
  useLayoutEffect(() => {
    const controller = new AbortController();
    scope.current = controller.signal;
    return () => controller.abort();
  }, []);
  return scope;
}
export function useExpiry(query, items, field) {
  const { clock } = query.currentData ?? {};
  const deadline =
    clock?.confirmed && items?.length
      ? Math.min(
          ...items.map((item) =>
            item[field]
              ? Date.parse(item[field]) +
                (item.requestType === "SCHEDULED_PAYMENT" ? 1 : 0)
              : Infinity,
          ),
        )
      : Infinity;
  const delay = deadline - clock?.server;
  const end = Number.isFinite(delay)
    ? { mono: clock.mono + delay, wall: clock.wall + delay }
    : null;
  const now = useClock(end?.mono, end?.wall, 1000);
  const expired = end && !live(end, now);
  const last = useRef();
  useEffect(() => {
    if (
      expired &&
      !query.isFetching &&
      !query.error &&
      last.current !== deadline
    ) {
      last.current = deadline;
      void query.refetch();
    }
  }, [expired, deadline, query]);
  return Boolean(expired);
}
