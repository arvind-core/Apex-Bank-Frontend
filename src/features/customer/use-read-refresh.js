import { useEffect, useRef } from "react";
import { useSelector } from "react-redux";

export function useReadRefresh(query, enabled = true) {
  const revision = useSelector((state) => state.auth.revision);
  const previous = useRef(revision);
  const renewedDuringRead = useRef(false);
  const { refetch, isFetching, isUninitialized, error } = query;
  const retryAt = error?.retryAt;
  useEffect(() => {
    if (!enabled || isUninitialized) return;
    const renewed = previous.current !== revision;
    previous.current = revision;
    // A protected read can renew its own bearer and replay once. Only a
    // cancelled read needs another check when renewal happened mid-request.
    if (isFetching) {
      if (renewed) renewedDuringRead.current = true;
      return;
    }
    const cancelled =
      renewedDuringRead.current && error?.status === "CANCELLED";
    renewedDuringRead.current = false;
    const refresh = () => {
      if (document.visibilityState !== "hidden" && !(retryAt > Date.now()))
        void refetch();
    };
    if (renewed || cancelled) refresh();
    const restore = (event) => {
      if (event.persisted) refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [
    revision,
    enabled,
    refetch,
    isFetching,
    isUninitialized,
    retryAt,
    error?.status,
  ]);
}
