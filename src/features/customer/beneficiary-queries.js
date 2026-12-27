import { bankApi } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import { beneficiaries, beneficiaryPath } from "@/shared/http/payment-paths";
import { readCustomer, freshCustomerSnapshot } from "./queries";
import { parseBeneficiaries, parseBeneficiary } from "./payment-contract";

export const beneficiaryApi = bankApi.injectEndpoints({
  endpoints: (build) => ({
    customerBeneficiaries: build.query({
      keepUnusedDataFor: 0,
      providesTags: (_data, _error, { userId }) => [
        { type: "CustomerBeneficiaries", id: userId },
      ],
      queryFn: (arg, api, _options, baseQuery) =>
        readCustomer(
          api,
          baseQuery,
          arg,
          beneficiaries,
          (data) => parseBeneficiaries(data, arg.page),
          { page: arg.page, pageSize: 20 },
        ),
    }),
    customerBeneficiary: build.query({
      keepUnusedDataFor: 0,
      providesTags: (_data, _error, { userId, beneficiaryId }) => [
        { type: "CustomerBeneficiary", id: userId + "/" + beneficiaryId },
      ],
      queryFn: (arg, api, _options, baseQuery) => {
        const path = beneficiaryPath(arg.beneficiaryId);
        return path
          ? readCustomer(api, baseQuery, arg, path, (data) =>
              parseBeneficiary(data, arg.beneficiaryId),
            )
          : { error: apiError("INVALID_RESPONSE") };
      },
    }),
  }),
});
export const { useCustomerBeneficiariesQuery } = beneficiaryApi;
export const readBeneficiary = (store, userId, beneficiaryId, signal) =>
  freshCustomerSnapshot(
    store,
    "customerBeneficiary",
    { userId, beneficiaryId },
    signal,
  );

export async function refreshBeneficiaries(
  store,
  userId,
  signal,
  beneficiaryId,
) {
  const names = ["customerBeneficiaries", "customerBeneficiary"];
  const running = names.flatMap((name) =>
    beneficiaryApi.util
      .selectCachedArgsForQuery(store.getState(), name)
      .flatMap((arg) => {
        if (arg.userId !== userId) return [];
        const pending = store.dispatch(
          beneficiaryApi.util.getRunningQueryThunk(name, arg),
        );
        pending?.abort();
        return pending ? [pending] : [];
      }),
  );
  await Promise.all(running);
  if (signal.aborted) return;
  store.dispatch(
    beneficiaryApi.util.invalidateTags([
      { type: "CustomerBeneficiaries", id: userId },
      ...(beneficiaryId
        ? [{ type: "CustomerBeneficiary", id: userId + "/" + beneficiaryId }]
        : []),
    ]),
  );
  return freshCustomerSnapshot(
    store,
    "customerBeneficiaries",
    { userId, page: 0 },
    signal,
    true,
  );
}
