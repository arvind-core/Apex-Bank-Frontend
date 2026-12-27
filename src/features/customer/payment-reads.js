import { decodeJpeg } from "@/features/customer-profile";
import { deadline } from "./payment-contract";
import { beforeEnd } from "./upi-operation";
import { freshCustomerSnapshot, refreshCustomerReads } from "./queries";
export const eligible = (account) =>
  account?.status === "ACTIVE" &&
  !account.suspendedUntil &&
  !account.closureCoolingEndsAt &&
  !account.closedAt;
export const accountRead = (active, accountId, signal, join = false) =>
  freshCustomerSnapshot(
    active.store,
    "customerAccountDetails",
    { userId: active.userId, accountId },
    signal,
    join,
  );

export async function refreshPayment(active, body) {
  const { store, userId, signal } = active;
  const accountIds = [
    body.sourceAccountId,
    ...(body.destinationAccountId ? [body.destinationAccountId] : []),
  ];
  const lists = await refreshCustomerReads(store, userId, {
    paymentSignal: signal,
    accountIds,
  });
  if (signal.aborted) return false;
  const results = await Promise.all([
    freshCustomerSnapshot(store, "customerDashboard", { userId }, signal, true),
    ...accountIds.map((id) => accountRead(active, id, signal, true)),
    ...lists,
  ]);
  return results.every((result) => result?.data && !result.error);
}

export async function loadPhoto(
  current,
  active,
  photo,
  started,
  serverDate,
  publish,
  check,
) {
  const end = deadline(photo.expiresAt, started, serverDate);
  const signal = current.controller.signal;
  if (!beforeEnd(end)) return;
  try {
    const result = await active.store.dispatch(
      (_dispatch, _getState, { session }) =>
        session.authorizedRequest(
          { path: photo.path, responseMedia: "jpeg" },
          signal,
        ),
    );
    if (
      !signal.aborted &&
      result.status === 200 &&
      (await decodeJpeg(result.data)) &&
      !signal.aborted &&
      beforeEnd(end)
    ) {
      current.photoEnd = end;
      publish({ photo: URL.createObjectURL(result.data) });
      check();
    }
  } catch {
    // Optional presentation data can fail independently of the verified recipient.
  }
}
