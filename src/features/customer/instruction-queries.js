import { bankApi } from "@/shared/http/api";
import { apiError } from "@/shared/http/errors";
import { instructionPath, isPaymentRead } from "@/shared/http/payment-paths";
import { readCustomer, freshCustomerSnapshot } from "./queries";
import { parseRecord, parseRecords } from "./instruction-contract";

const tags = (_data, _error, { userId }) => [
  { type: "CustomerInstructions", id: userId },
];
export const instructionApi = bankApi.injectEndpoints({
  endpoints: (build) => ({
    customerInstructions: build.query({
      keepUnusedDataFor: 0,
      providesTags: tags,
      queryFn: (arg, api, _options, baseQuery) => {
        const { base, params } = arg;
        if (!isPaymentRead({ path: base, params }))
          return { error: apiError("INVALID_RESPONSE") };
        return readCustomer(
          api,
          baseQuery,
          arg,
          base,
          (data, clock) => parseRecords(data, base, params, clock),
          params,
        );
      },
    }),
    customerInstruction: build.query({
      keepUnusedDataFor: 0,
      providesTags: tags,
      queryFn: (arg, api, _options, baseQuery) => {
        const { base, id } = arg;
        const path = instructionPath(base, id);
        if (!path) return { error: apiError("INVALID_RESPONSE") };
        return readCustomer(api, baseQuery, arg, path, (data, clock) =>
          parseRecord(data, base, clock, id),
        );
      },
    }),
  }),
});
export const { useCustomerInstructionsQuery } = instructionApi;
export function readRecord(active, base, id, signal) {
  return freshCustomerSnapshot(
    active.store,
    "customerInstruction",
    { userId: active.userId, base, id },
    signal,
  );
}
export async function openRecord(active, base, id, signal) {
  const result = await readRecord(active, base, id, signal);
  if (!result.data || signal.aborted) return result;
  // Keep the exact detail subscribed while the review is open. The guard
  // compares request IDs after parallel reads and credential renewal.
  const subscription = active.store.dispatch(
    instructionApi.endpoints.customerInstruction.initiate({
      userId: active.userId,
      base,
      id,
    }),
  );
  signal.addEventListener("abort", subscription.unsubscribe, { once: true });
  return result;
}
export function refreshRecords(active, base, params, version) {
  const { store, userId, signal } = active;
  for (const name of ["customerInstructions", "customerInstruction"]) {
    for (const arg of instructionApi.util.selectCachedArgsForQuery(
      store.getState(),
      name,
    )) {
      if (arg.userId === userId && arg.base === base)
        store
          .dispatch(instructionApi.util.getRunningQueryThunk(name, arg))
          ?.abort();
    }
  }
  return freshCustomerSnapshot(
    store,
    "customerInstructions",
    { userId, base, params: { ...params, page: 0 }, version },
    signal,
    true,
  );
}
