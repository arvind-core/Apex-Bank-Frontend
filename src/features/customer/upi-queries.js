import { bankApi } from "@/shared/http/api";
import { upisPath } from "@/shared/http/upi-paths";
import { readCustomer } from "./queries";
import { parseUpis } from "./upi-contract";

export const upiApi = bankApi.injectEndpoints({
  endpoints: (build) => ({
    customerUpis: build.query({
      providesTags: (_data, _error, { userId }) => [
        { type: "CustomerUpis", id: userId },
      ],
      queryFn: (arg, api, _options, baseQuery) =>
        readCustomer(api, baseQuery, arg, upisPath, parseUpis),
    }),
  }),
});

export const { useCustomerUpisQuery } = upiApi;
