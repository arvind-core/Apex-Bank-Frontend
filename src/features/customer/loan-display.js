import { formatBankDate } from "@/shared/format";
import { useClock } from "@/shared/verification/clock";
import { instantMs } from "@/shared/http/history-paths";
import { bankNow } from "./history-queries";
const statuses = {
  PENDING_REVIEW: "Pending review",
  OFFER_PENDING: "Revised offer",
  ACCEPTED_AWAITING_FUNDS: "Accepted, awaiting funds",
  DISBURSED: "Disbursed",
  REJECTED: "Rejected",
  DECLINED: "Declined",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired",
};
export const statusLabel = (status) => statuses[status];
export const openStatus = (status) =>
  ["PENDING_REVIEW", "OFFER_PENDING", "ACCEPTED_AWAITING_FUNDS"].includes(
    status,
  );
export const dateTime = (value) =>
  formatBankDate(value, { seconds: true }) + " IST";
// Use the bank's upper time bound and elapsed clocks to withhold stale actions.
export function useLoanDeadline(data, deadline) {
  const clock = data?.clock;
  const end = clock && deadline ? instantMs(deadline) - clock.server : 0;
  const time = useClock(
    end > 0 ? clock.mono + end : 0,
    end > 0 ? clock.wall + end : 0,
    30000,
  );
  return !!clock && !!deadline && bankNow(clock, time) >= instantMs(deadline);
}
