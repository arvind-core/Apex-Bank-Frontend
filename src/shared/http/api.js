import { createApi } from "@reduxjs/toolkit/query/react";
import { apiError } from "./errors";

export const bankApi = createApi({
  reducerPath: "bankApi",
  baseQuery: async (args, api) => {
    try {
      if (/^\/auth(?:\/|$)/.test(args.path) || args.responseMedia)
        return { error: apiError("INVALID_RESPONSE") };
      const result = args.protected
        ? await api.extra.session.authorizedRequest(args, api.signal)
        : await api.extra.request({ ...args, signal: api.signal });
      return result.error
        ? {
            error: result.error,
            ...(Number.isSafeInteger(result.retryAt) &&
              result.retryAt > 0 && { meta: { retryAt: result.retryAt } }),
          }
        : {
            data: result.data,
            meta: { status: result.status, pending: result.pending },
          };
    } catch {
      return { error: apiError("INVALID_RESPONSE") };
    }
  },
  endpoints: () => ({}),
});
