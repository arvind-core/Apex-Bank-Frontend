import {
  ArrowLeftRight,
  CreditCard,
  History,
  House,
  Landmark,
  ListChecks,
  Wallet,
} from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { useStore } from "react-redux";
import { Workspace } from "@/shared/layouts/workspace";
import {
  accountsPath,
  cardsPath,
  loansPath,
  historyPath,
  payPath,
  beneficiariesPath,
  moneyRequestsPath,
  scheduledPaymentsPath,
} from "@/shared/navigation/customer-paths";
import { createSelfService } from "./self-service";
import { NotificationBell } from "./notifications";
import { FeatureAccountGuidance } from "./account-guidance";
import { pendingPath } from "@/shared/navigation/customer-paths";
import { CustomerContext, emptyFilters } from "./workspace-context";
import "./customer.css";

const customerNav = [
  { label: "Home", icon: House, to: "/customer/dashboard" },
  { label: "Accounts", icon: Wallet, to: accountsPath, end: false },
  {
    label: "Pay",
    icon: ArrowLeftRight,
    to: payPath,
    also: [beneficiariesPath, moneyRequestsPath, scheduledPaymentsPath],
  },
  { label: "History", icon: History, to: historyPath, end: false },
  { label: "Cards", icon: CreditCard, to: cardsPath, end: false },
  { label: "Loans & EMIs", icon: Landmark, to: loansPath, end: false },
  { label: "Pending requests", icon: ListChecks, to: pendingPath, end: false },
];

export function CustomerWorkspace({
  opening,
  lifecycle,
  closure,
  transfer,
  upi,
  upiPin,
  payments,
  statementService,
  session,
  ...props
}) {
  const store = useStore();
  const { identity } = props;
  const [self] = useState(() =>
    createSelfService({ store, identity, session, avatar: props.avatar }),
  );
  useLayoutEffect(() => {
    const signal = session.verifiedWorkSignal(identity);
    self.connect();
    opening.connect(store, identity, signal);
    lifecycle.connect(store, identity, signal);
    closure.connect(store, identity, signal);
    transfer.connect(store, identity, signal);
    upi.connect(store, identity, signal);
    upiPin.connect(store, identity, signal);
    payments.connect(store, identity, signal);
    statementService.connect(store, identity, signal);
  }, [
    closure,
    identity,
    lifecycle,
    opening,
    payments,
    statementService,
    session,
    self,
    store,
    transfer,
    upi,
    upiPin,
  ]);
  const [historyMemory] = useState(() => ({
    lists: new Map(),
    back: new Map(),
    selection: new Map(),
  }));
  const [revealed, setRevealed] = useState(false);
  const [selection, setSelection] = useState({
    filters: emptyFilters,
    version: 0,
  });
  return (
    <CustomerContext.Provider
      value={{
        ...selection,
        self,
        selectFilters: (filters) =>
          setSelection(({ version }) => ({ filters, version: version + 1 })),
        revealed,
        toggleVisibility: () => setRevealed((visible) => !visible),
        userId: props.identity.userId,
        opening,
        lifecycle,
        closure,
        transfer,
        upi,
        upiPin,
        payments,
        statementService,
        session,
        identity,
        historyMemory,
        avatar: props.avatar,
        securityPath: props.securityPath,
        onSignOut: props.onSignOut,
      }}
    >
      <Workspace
        {...props}
        notifications={<NotificationBell />}
        sectionNav={<FeatureAccountGuidance />}
        density="customer"
        title="Customer workspace"
        home="/customer/dashboard"
        items={customerNav}
      />
    </CustomerContext.Provider>
  );
}
