import { bankApi } from "@/shared/http/api";
import { upisPath, upiPinStatusPath } from "@/shared/http/upi-paths";
import { readCustomer } from "./queries";
import { parsePinStatus, parseUpis } from "./upi-contract";

export const upiApi = bankApi.injectEndpoints({
  endpoints: (build) => ({
    customerUpiPinStatus: build.query({
      keepUnusedDataFor: 0,
      providesTags: (_data, _error, { userId }) => [
        { type: "CustomerUpiPinStatus", id: userId },
      ],
      queryFn: (arg, api, _options, baseQuery) =>
        readCustomer(api, baseQuery, arg, upiPinStatusPath, parsePinStatus),
    }),
    customerUpis: build.query({
      providesTags: (_data, _error, { userId }) => [
        { type: "CustomerUpis", id: userId },
      ],
      queryFn: (arg, api, _options, baseQuery) =>
        readCustomer(api, baseQuery, arg, upisPath, parseUpis),
    }),
  }),
});

export const { useCustomerUpisQuery, useCustomerUpiPinStatusQuery } = upiApi;

export function invalidatePinStatus(store, userId) {
  const { dispatch } = store;
  dispatch(
    upiApi.util.updateQueryData("customerUpiPinStatus", { userId }, () => ({
      discarded: true,
    })),
  );
  // A read started before completion cannot establish the resulting status.
  dispatch(
    upiApi.util.getRunningQueryThunk("customerUpiPinStatus", { userId }),
  )?.abort();
  dispatch(
    upiApi.util.invalidateTags([{ type: "CustomerUpiPinStatus", id: userId }]),
  );
}
