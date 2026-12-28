import { z } from "zod";
import { isCanonicalUuid } from "./paths";
import { uuid, positive } from "./payment-paths";
import { utc, instantKey } from "./history-paths";
import { exact } from "./card-fields";
import { codeSchema } from "@/shared/verification/email-code";
import {
  isServicingRead,
  servicingIntegers,
  servicingNumbers,
  servicingWriteSpec,
} from "./servicing-paths";
import { paise } from "./payment-receipt";

export const productsApi = "/loan-products";
export const loansApi = "/loan-applications";
export const isLoanApi = (path) =>
  /^\/(?:api\/v1\/)?(?:loan-(?:products|applications)|loans)(?:[^\w-]|$)/i.test(
    path,
  );
export const loanProductApi = (id) =>
  isCanonicalUuid(id) ? productsApi + "/" + id : null;
export const loanApplicationApi = (id) =>
  isCanonicalUuid(id) ? loansApi + "/" + id : null;
export const loanStatuses = [
  "PENDING_REVIEW",
  "OFFER_PENDING",
  "ACCEPTED_AWAITING_FUNDS",
  "DISBURSED",
  "REJECTED",
  "DECLINED",
  "CANCELLED",
  "EXPIRED",
];
export const loanSorts = [
  "createdAt,desc",
  "createdAt,asc",
  "validTill,asc",
  "validTill,desc",
];
const page = z.strictObject({
  page: z.int().min(0).max(10000).optional(),
  pageSize: z.int().min(1).max(100).optional(),
});
const filters = page
  .extend({
    status: z.enum(loanStatuses).optional(),
    loanProductId: uuid.optional(),
    createdFrom: utc.optional(),
    createdTo: utc.optional(),
    sort: z.enum(loanSorts).optional(),
  })
  .refine(
    ({ createdFrom, createdTo }) =>
      !createdFrom ||
      !createdTo ||
      instantKey(createdFrom) < instantKey(createdTo),
  );

export function isLoanRead({
  path,
  method = "GET",
  body,
  headers,
  params,
  responseMedia,
}) {
  if (
    method !== "GET" ||
    body !== undefined ||
    headers !== undefined ||
    responseMedia !== undefined
  )
    return false;
  if (/^\/loans(?:\/|$)/.test(path)) return isServicingRead(path, params);
  if (path === productsApi || path === loansApi)
    return (
      params === undefined ||
      exact(path === productsApi ? page : filters, params)
    );
  const id = path.split("/")[2];
  return (
    params === undefined &&
    (path === loanProductApi(id) || path === loanApplicationApi(id))
  );
}

export const principal = positive.pipe(
  z
    .string()
    .refine((value) => paise(value) >= 100n && paise(value) <= 1000000000n),
);
export const tenure = z.int().min(1).max(360);
export const version = z.int().positive();
const base = {
  loanProductId: uuid,
  branchId: uuid,
  requestedAmount: principal,
  requestedTenureMonths: tenure,
  previewedProductVersion: version,
};
const consent = { automaticEmiConsent: z.literal(true) };
const proof = { verificationChallengeId: uuid };
const keyed = z.strictObject({ "Idempotency-Key": uuid });
const preview = z.strictObject({ amount: principal, tenureMonths: tenure });
const families = {
  apply: { ...base, disbursementAccountId: uuid, ...consent },
  change: { accountId: uuid, ...consent },
  accept: { offerId: uuid, accountId: uuid, ...consent },
};
export function loanCommandPath(operation, id, stage = "final", challengeId) {
  const target = loanApplicationApi(id);
  if (operation === "apply" ? id !== undefined : !target) return null;
  const path =
    operation === "apply"
      ? loansApi
      : operation === "change"
        ? target + "/disbursement-account"
        : operation === "cancel"
          ? target + "/cancellation"
          : ["accept", "decline"].includes(operation)
            ? target + "/offer-acceptance"
            : null;
  if (stage === "final") return path;
  if (!Object.hasOwn(families, operation)) return null;
  const start =
    path +
    (operation === "apply"
      ? "/disbursement-account-challenges"
      : "/challenges");
  if (stage === "start") return start;
  return stage === "verify" && isCanonicalUuid(challengeId)
    ? start + "/" + challengeId + "/verify"
    : null;
}

export function loanWriteSpec({
  method,
  path,
  params,
  headers,
  body,
  responseMedia,
}) {
  if (params !== undefined || responseMedia !== undefined) return null;
  const id = path.split("/")[2];
  if (
    method === "POST" &&
    path === loanProductApi(id) + "/emi-preview" &&
    headers === undefined &&
    exact(preview, body)
  )
    return { operation: "preview", field: "amount" };
  if (!exact(keyed, headers)) return null;
  if (method === "POST") {
    if (path === loansApi && exact(z.strictObject(base), body))
      return { operation: "apply", field: "requestedAmount" };
    if (path === loanCommandPath("cancel", id) && body === undefined)
      return { operation: "cancel" };
    if (
      path === loanCommandPath("decline", id) &&
      exact(
        z.strictObject({ offerId: uuid, decision: z.literal("DECLINE") }),
        body,
      )
    )
      return { operation: "decline" };
  }
  const challengeId = path.split("/").at(-2);
  for (const [operation, fields] of Object.entries(families)) {
    const target = operation === "apply" ? undefined : id;
    for (const stage of ["start", "verify", "final"]) {
      if (
        method !==
          (operation === "change" && stage === "final" ? "PUT" : "POST") ||
        path !== loanCommandPath(operation, target, stage, challengeId)
      )
        continue;
      const extra =
        stage === "start"
          ? {}
          : stage === "verify"
            ? codeSchema().shape
            : {
                ...proof,
                ...(operation === "accept" && {
                  decision: z.literal("ACCEPT"),
                }),
              };
      if (exact(z.strictObject({ ...fields, ...extra }), body))
        return {
          operation,
          stage,
          field: operation === "apply" ? "requestedAmount" : undefined,
        };
    }
  }
  return null;
}

// The coordinator hands the originating operation a factory only at
// dispatch. Its closure retains the business fields, never the proof,
// the original dialog signal, or the access token.
const lookups = new WeakMap();
function writeSpec(args) {
  return /^\/loans(?:\/|$)/.test(args.path)
    ? servicingWriteSpec(args)
    : loanWriteSpec(args);
}

function lookupFactory(args, identity, sessionSignal) {
  const spec = writeSpec(args);
  if (
    spec?.stage !== "final" ||
    !args.body.verificationChallengeId ||
    !Object.isFrozen(args.headers)
  )
    return null;
  const { verificationChallengeId: Proof, ...business } = args.body;
  const original = Object.freeze({
    method: args.method,
    path: args.path,
    headers: args.headers,
    body: Object.freeze(business),
  });
  const wall = Date.now();
  const mono = performance.now();
  const retained = () =>
    !spec.servicing ||
    (Date.now() >= wall &&
      Date.now() - wall < 86400000 &&
      performance.now() >= mono &&
      performance.now() - mono < 86400000);
  return makeLookup(original, identity.userId, spec, sessionSignal, retained);
}
function makeLookup(original, owner, spec, sessionSignal, retained) {
  return (isCurrent) => {
    if (sessionSignal.aborted || !retained() || !isCurrent()) return null;
    const request = Object.freeze({ ...original });
    lookups.set(request, { spec, owner, sessionSignal, isCurrent, retained });
    return request;
  };
}

export function loanRequestSpec(args, identity, signal) {
  const lookup = lookups.get(args);
  if (!lookup) return writeSpec(args);
  if (
    lookup.sessionSignal.aborted ||
    !lookup.retained() ||
    args.signal?.aborted ||
    !lookup.isCurrent() ||
    (identity &&
      (identity.userId !== lookup.owner ||
        identity.role !== "CUSTOMER" ||
        signal !== lookup.sessionSignal))
  )
    return null;
  return lookup.spec;
}

// Preserve the exact capability only on the coordinator's signal copy.
export function loanRequestWithSignal(
  args,
  signal,
  identity,
  sessionSignal,
  onDispatch,
) {
  const lookup = lookups.get(args);
  if (!lookup) {
    if (
      onDispatch &&
      identity?.role === "CUSTOMER" &&
      sessionSignal &&
      !sessionSignal.aborted
    ) {
      const factory = lookupFactory(args, identity, sessionSignal);
      if (factory) onDispatch(factory);
    }
    return { ...args, signal };
  }
  const request = Object.freeze({ ...args, signal });
  lookups.set(request, lookup);
  return request;
}

const terms = [
  "minimumAmount",
  "maximumAmount",
  "annualInterestRate",
  "minimumTenureMonths",
  "maximumTenureMonths",
  "processingFeeRate",
  "earlyClosureFeeRate",
  "minimumAge",
  "maximumAge",
  "minimumTrustScore",
  "overdueFee",
];
const amounts = [
  "processingFee",
  "netProceeds",
  "regularEmi",
  "finalEmi",
  "totalInterest",
  "totalInstallmentsPayable",
];
const application = [
  ...terms,
  ...amounts,
  "requestedAmount",
  "requestedTenureMonths",
  "approvedAmount",
  "productVersion",
];
const product = [...terms, "version"];
const paging = ["page", "pageSize"];
export const loanIntegers = new Set([
  "version",
  "productVersion",
  "page",
  "pageSize",
  "minimumTenureMonths",
  "maximumTenureMonths",
  "minimumAge",
  "maximumAge",
  "minimumTrustScore",
  "tenureMonths",
  "requestedTenureMonths",
  "codeLength",
  ...servicingIntegers,
]);
export function loanFields(path, write) {
  if (/^\/loans(?:\/|$)/.test(path))
    return new Set(servicingNumbers(path, write));
  if (write?.stage === "start" || write?.stage === "verify")
    return new Set(["codeLength"]);
  if (write?.operation === "preview")
    return new Set([
      ...amounts,
      "annualInterestRate",
      "grossAmount",
      "productVersion",
      "tenureMonths",
    ]);
  const list = path === productsApi || (path === loansApi && !write);
  return new Set([
    ...(path.startsWith(productsApi) ? product : application),
    ...(list ? paging : []),
  ]);
}
