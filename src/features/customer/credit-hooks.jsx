import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/shared/ui/button";
import { useCustomer } from "./workspace-context";
import { setCardRecord } from "./card-actions";
import { creditSession, applicationScope } from "./credit-actions";
import { CreditDialog, Receipt } from "./credit-operation";
import { titles } from "./credit-labels";
export function useCreditActions(cardId, denied) {
  const { session, identity } = useCustomer();
  const service = creditSession(session, identity);
  const scope = cardId ?? applicationScope;
  const [action, setAction] = useState(null);
  const trigger = useRef(null);
  const close = useCallback(() => setAction(null), []);
  const record = useSyncExternalStore(
    (notify) => {
      service?.listeners.add(notify);
      return () => service?.listeners.delete(notify);
    },
    () => service?.operations.get(scope) ?? null,
  );
  useLayoutEffect(() => {
    if (denied && service) {
      service.receipts.delete(scope);
      if (record?.stage === "confirmed") setCardRecord(service, scope, null);
      if (action) queueMicrotask(close);
    }
  }, [denied, service, record, scope, close, action]);
  const unknown = record?.stage === "unknown";
  const open = (operation, event, remove = false) => {
    trigger.current = event.currentTarget;
    setAction({ operation, remove });
  };
  const button = (
    operation,
    { label, remove, disabled, variant = "secondary" } = {},
  ) => (
    <Button
      variant={variant}
      disabled={!service || disabled || unknown || record?.stage === "sending"}
      onClick={(event) => open(operation, event, remove)}
    >
      {label ?? titles[operation]}
    </Button>
  );
  return {
    button,
    unknown,
    notice: (
      <>
        {unknown && (
          <section className="customer-panel">
            <p role="alert">
              Result not confirmed. Check the bank’s records for{" "}
              {titles[record.intent.operation].toLowerCase()}.
            </p>
            <Button onClick={(event) => open(record.intent.operation, event)}>
              Check bank status
            </Button>
          </section>
        )}
        {!denied && <Receipt record={service?.receipts.get(scope)} />}
      </>
    ),
    dialog: action && service && !denied && (
      <CreditDialog
        {...action}
        cardId={cardId}
        service={service}
        close={close}
        trigger={trigger}
        initialRecord={record}
      />
    ),
  };
}
