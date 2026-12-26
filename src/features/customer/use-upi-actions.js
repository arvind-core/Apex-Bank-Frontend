import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useRetryReady } from "@/shared/http/use-retry-ready";
import { useCustomer } from "./workspace-context";

export function useUpiActions(fallback) {
  const { upi } = useCustomer();
  const [route] = useState(() => Symbol());
  const view = useSyncExternalStore(upi.subscribe, upi.get);
  const trigger = useRef(null);
  const alive = useRef(false);
  const submitting = useRef(false);
  const generation = useRef(0);
  const [dialog, setDialog] = useState(null);
  const [message, setMessage] = useState(null);
  const ready = useRetryReady(view.retryAt);
  const focusFallback = useCallback(
    () => fallback.current?.focus(),
    [fallback],
  );

  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      upi.leave(route);
    };
  }, [route, upi]);

  function open(event, review, mode) {
    if (view.busy || !ready) return;
    trigger.current = event.currentTarget;
    setMessage(null);
    if (mode === "prefix") upi.forgetRetry();
    setDialog({ review, mode });
  }

  function close() {
    generation.current += 1;
    upi.leave(route);
    setDialog(null);
  }

  async function submit() {
    if (!dialog || submitting.current) return;
    submitting.current = true;
    const marker = generation.current;
    try {
      const result = await upi.submit(dialog.review, route, dialog.mode);
      if (!alive.current || marker !== generation.current) return;
      if (result.scheduleCount)
        setDialog({ ...dialog, mode: "schedule", count: result.scheduleCount });
      else {
        setDialog(null);
        setMessage(result.message ?? null);
      }
    } finally {
      submitting.current = false;
    }
  }

  function restoreFocus(event) {
    event.preventDefault();
    if (!alive.current) return;
    const button = trigger.current;
    (button?.isConnected && !button.disabled
      ? button
      : fallback.current
    )?.focus();
  }

  return {
    busy: view.busy,
    blocked: view.busy || !ready,
    ready,
    open,
    close,
    submit,
    dialog,
    setDialog,
    view,
    upi,
    restoreFocus,
    focusFallback,
    message,
    clearMessage: () => setMessage(null),
  };
}
