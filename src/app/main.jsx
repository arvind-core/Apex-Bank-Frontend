import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { RouterProvider } from "react-router/dom";
import "@fontsource/lato/latin-400.css";
import "@fontsource/lato/latin-700.css";
import "@fontsource/lato/latin-900.css";
import { createCustomerAvatar } from "@/features/customer-profile";
import { createTheme } from "@/shared/ui/theme-state";
import { createLivenessProbe } from "./liveness";
import { createBankRouter } from "./router";
import { createBankStore } from "./store";
import "./styles.css";

const theme = createTheme();
const { store, session } = createBankStore();
const avatar = createCustomerAvatar({ store, session });
const disposeSession = session.dispose;
session.dispose = () => {
  avatar.dispose();
  disposeSession();
};
const router = createBankRouter({ theme, session, avatar });
if (import.meta.hot) import.meta.hot.dispose(session.dispose);

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <Provider store={store}>
      <RouterProvider router={router} />
    </Provider>
  </StrictMode>,
);
createLivenessProbe()();
