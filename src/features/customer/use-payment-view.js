import { useLayoutEffect, useState, useSyncExternalStore } from "react";

export function usePaymentView(service) {
  const [token] = useState(() => Symbol());
  const view = useSyncExternalStore(service.subscribe, service.get);
  useLayoutEffect(() => {
    service.enter(token);
    return () => service.leave(token);
  }, [service, token]);
  return { token, view };
}
