import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { skipToken } from "@reduxjs/toolkit/query";
import { cardSession, setCardRecord } from "./card-actions";
import { useCustomerCardQuery } from "./card-queries";
import { useCustomer } from "./workspace-context";

const emptySubscribe = () => () => {};

export function useCardRecord(scope) {
  return useSessionCardRecord(scope, "operations");
}

export function useCardReceipt(scope) {
  return useSessionCardRecord(scope, "receipts");
}

function useSessionCardRecord(scope, records) {
  const { session, identity } = useCustomer();
  const sessionService = useCallback(
    () => cardSession(session, identity),
    [session, identity],
  );
  return useSyncExternalStore(
    (notify) => {
      const listeners = sessionService()?.listeners;
      if (!listeners) return emptySubscribe();
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => sessionService()?.[records].get(scope) ?? null,
  );
}

export function useForgetDeniedCard(scope, status) {
  const { session, identity } = useCustomer();
  useEffect(() => {
    if (!scope || ![401, 403, 404].includes(status)) return;
    const service = cardSession(session, identity);
    if (!service) return;
    const record = service.operations.get(scope);
    // A denied read hides receipts but cannot resolve an interrupted write.
    const removed = service.receipts.delete(scope);
    if (record?.stage === "confirmed") setCardRecord(service, scope, null);
    else if (removed) setCardRecord(service, scope, record);
  }, [identity, scope, session, status]);
}

export function useCardScope(cardId) {
  const { userId } = useCustomer();
  const query = useCustomerCardQuery(cardId ? { userId, cardId } : skipToken, {
    refetchOnMountOrArgChange: true,
  });
  useForgetDeniedCard(cardId, query.error?.status);
  const [cachedEntry] = useState(() =>
    query.isFetching ? undefined : query.requestId,
  );
  const card =
    !query.error &&
    query.currentData?.cardId === cardId &&
    query.requestId !== cachedEntry
      ? query.currentData
      : null;
  return { query, card };
}
