import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { cardId, purchaseReceipt } from "../../../tests/card-data";
import { CardAcknowledgment } from "./card-operation";
import { CardReadError, InvalidCardRoute, PurchaseFacts } from "./cards-page";
import { CustomerContext } from "./workspace-context";

describe("card presentation", () => {
  it("masks receipt amounts by default and displays the bank’s INR amounts with amount visibility", () => {
    const item = purchaseReceipt(1, {
      amount: "10.25",
      totalDebit: "10.25",
      balanceAfter: "89.75",
    });
    const facts = (revealed) => (
      <CustomerContext.Provider value={{ revealed }}>
        <PurchaseFacts item={item} />
      </CustomerContext.Provider>
    );
    const { rerender } = render(facts(false));
    expect(screen.queryByText("₹10.25")).not.toBeInTheDocument();
    expect(screen.getAllByText("Amount hidden")).toHaveLength(4);
    rerender(facts(true));
    expect(screen.getAllByText("₹10.25")).toHaveLength(2);
    expect(screen.getByText("₹89.75")).toBeInTheDocument();
  });

  it("renders a safe retry while displaying the bank-read failure separately", async () => {
    const refetch = vi.fn();
    render(
      <CardReadError
        label="Card details"
        query={{
          refetch,
          isFetching: false,
          error: {
            status: 503,
            message: "The service is temporarily unavailable.",
          },
        }}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Card details unavailable" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("keeps pending limit acknowledgment distinct from applied status", () => {
    const result = { status: "PENDING_MANAGER_REVIEW", requestId: cardId(811) };
    render(
      <CardAcknowledgment
        record={{
          stage: "confirmed",
          intent: { operation: "limit-requests" },
          result,
        }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Limit request submitted for manager review.",
    );
    expect(
      screen.getByText("Request reference " + result.requestId),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("The bank confirmed your card change."),
    ).not.toBeInTheDocument();
  });

  it("offers a safe return when a route does not identify a valid card", () => {
    render(
      <MemoryRouter>
        <InvalidCardRoute />
      </MemoryRouter>,
    );
    expect(
      screen.getByRole("heading", { name: "Card unavailable" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Cards" })).toHaveAttribute(
      "href",
      "/customer/cards",
    );
  });
});
