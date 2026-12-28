import { configureStore } from "@reduxjs/toolkit";
import { bankApi } from "@/shared/http/api";
import { authReducer } from "./session/auth-state";
import { createSessionCoordinator } from "./session/coordinator";
import { createTabCoordination } from "./session/tab-coordination";

function createDeferredTransport(instance) {
  let transport;
  return async (...args) => {
    transport ??= import("@/shared/http/client").then(({ createTransport }) =>
      createTransport(instance),
    );
    return (await transport)(...args);
  };
}

export function createBankStore({
  request: injectedRequest,
  transport,
  tabs = createTabCoordination(),
  now,
} = {}) {
  const request = injectedRequest ?? createDeferredTransport(transport);
  const dependencies = { request };
  const store = configureStore({
    reducer: { auth: authReducer, [bankApi.reducerPath]: bankApi.reducer },
    middleware: (getDefault) =>
      getDefault({ thunk: { extraArgument: dependencies } }).concat(
        bankApi.middleware,
      ),
    devTools: false,
  });
  const session = createSessionCoordinator({
    store,
    request,
    tabs,
    now,
    resetCache: () => store.dispatch(bankApi.util.resetApiState()),
  });
  dependencies.session = session;
  session.publicRequest = (args) => request(args);
  return { store, session };
}
