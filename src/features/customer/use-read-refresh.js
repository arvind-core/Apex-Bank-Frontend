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
      (renewed || renewedDuringRead.current) && error?.status === "CANCELLED";
    renewedDuringRead.current = false;
    if (cancelled && navigator.onLine && !(retryAt > Date.now()))
      void refetch();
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
