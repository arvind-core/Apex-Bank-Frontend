import { CircleHelp, CreditCard, Landmark, Wallet } from "lucide-react";

export const sections = [
  {
    id: "accounts",
    label: "Accounts",
    icon: Wallet,
    heading: "Accounts for everyday banking",
    body: "Savings accounts are designed for personal banking. Current accounts are designed for regular business payments and collections.",
  },
  {
    id: "cards",
    label: "Cards",
    icon: CreditCard,
    heading: "Debit and credit cards",
    body: "Debit cards draw from a linked account. Credit cards have a separate limit, a billing cycle and a payment due date.",
  },
  {
    id: "loans",
    label: "Loans",
    icon: Landmark,
    heading: "Loans and repayments",
    body: "Review loan terms, repayment schedules and monthly instalments before deciding whether to borrow.",
  },
  {
    id: "help",
    label: "Help",
    icon: CircleHelp,
    heading: "About this experience",
    body: "Apex Bank is a simulation for exploring how banking services work. It does not hold deposits, issue cards or move real money.",
  },
];
