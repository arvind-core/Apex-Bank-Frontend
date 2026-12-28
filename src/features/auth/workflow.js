import { useCallback, useEffect, useRef, useState } from "react";

const initial = () => ({ step: "start", rotation: 0 });

export function useWorkflow(session) {
  const [view, setView] = useState(initial);
  const active = useRef(null);
  const privateValues = useRef({});
  const cancel = useCallback(() => {
    active.current?.abort();
    active.current = null;
    privateValues.current.passwordWorkflow?.dispose();
    privateValues.current = {};
  }, []);
  const restart = useCallback(() => {
    cancel();
    setView((current) => ({ ...initial(), rotation: current.rotation + 1 }));
  }, [cancel]);

  const expire = useCallback(() => {
    cancel();
    setView((current) => ({
      ...initial(),
      step: "expired",
      error: "The verification window has closed. Start again.",
      rotation: current.rotation + 1,
    }));
  }, [cancel]);

  useEffect(() => {
    const unsubscribe = session.subscribeInvalidation(restart);
    return () => {
      unsubscribe();
      cancel();
    };
  }, [session, restart, cancel]);

  function update(patch) {
    setView((current) => ({ ...current, ...patch }));
  }

  async function run(operation) {
    if (active.current || (view.retryAt ?? 0) > Date.now()) return;
    const controller = new AbortController();
    active.current = controller;
    update({
      busy: true,
      error: undefined,
      notice: undefined,
      fields: undefined,
    });
    try {
      await operation(controller.signal, (patch) => {
        if (!controller.signal.aborted) update(patch);
      });
    } catch {
      if (!controller.signal.aborted) {
        update({
          error: "The request could not be completed. Please try again.",
        });
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        update({ busy: false });
      }
    }
  }

  return {
    view,
    update,
    restart,
    expire,
    run,
    privateValues,
    put(name, value) {
      privateValues.current[name] = value;
    },
    forget() {
      privateValues.current.passwordWorkflow?.dispose();
      privateValues.current = {};
    },
  };
}
