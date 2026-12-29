# Apex Bank Frontend

A single React SPA for a simulated Indian bank. The public site introduces accounts, cards and loans, with a masked example of account overview. Customers and employees can sign in with a User ID, password and email verification code. The app supports customer registration, User ID and password recovery, employee invitation acceptance and authenticated password changes. Registration creates a customer identity. The verified customer workspace includes a financial dashboard, account opening, an account list and account details. The Manager workspace supports branch operations and customer servicing. The Admin workspace covers bank-wide finance, branch funding, organization, employee access, bank policies, loan products and audit exports.

## Local setup

Use Node.js **24.20.0**, pinned in `.nvmrc`, and npm **11.19.0**, the version used for verification. The package supports Node.js 24.x.

```sh
nvm use
npm ci
npm run dev
```

Open `http://127.0.0.1:8080`. The public experience works without Java or a backend. Development proxies only the `/api/v1` path segment and `/actuator/health/liveness` to `http://[::1]:8080`. Both listeners use port 8080 on different loopback addresses. If the port is occupied, check which address owns the listener and use the documented addresses. Keep browser requests same-origin and leave the backend's cookie attributes intact.

`npm run preview` serves a prior build on `http://127.0.0.1:4173` without a proxy. Stop any existing preview before running Playwright. Preview serves the SPA on direct links and the transport treats HTML on API routes as an invalid response.

## Architecture

- `src/app` composes route metadata, providers, one Redux store per SPA and the session coordinator. `src/features` exposes public entry points through each feature's `index.js`. ESLint checks those boundaries.
- `src/shared` owns the Axios transport and RTK Query API, Lato typography, semantic Tailwind tokens, source-owned shadcn-style Radix primitives, layout and INR/date formatting. The transport keeps bare safe integers as numbers and retains the exact text of fractional, exponent and unsafe integer tokens. Supply plain decimal strings to the INR formatter for amounts with paise or values outside the safe integer range. Exponent notation and fractions beyond two decimal places display as unavailable.
- Numeric JSON responses require browser support for `JSON.parse` reviver `context.source`. Browsers without it reject payloads containing JSON numbers to protect against rounding. String-only identity responses still work.
- Protected routes verify candidates through `/auth/me` before publishing an access token. Sign-in finishes inside the session lock and requires the returned user UUID and role to match the active identity from `/auth/me`. The router consumes an in-memory, role-validated destination after verification. Authentication forms use transient state and the shared transport directly for credential exchanges. For normal feature data, inject endpoints into `bankApi` and opt individual protected reads into replay with `replay: "safe-read"`. Use targeted tag invalidation after confirmed mutations and endpoint-specific infinite queries with a Load More action for future pageable lists.
- Cookie-changing operations use a same-origin Web Lock. Storage and BroadcastChannel carry invalidation markers only. If the browser cannot coordinate safely, protected routes explain how to recover. A failed or uncertain rotation clears private data. Documented 429 and 503 responses allow deliberate retry when the server's retry window permits. An ambiguous response requires a new sign-in. When server logout is unconfirmed, a notice remains visible and a deliberate retry is available while the logout intent is still current.
- The verified customer header reads `/customers/me` and retains the display name and a validated JPEG object URL in memory. The avatar persists during SPA navigation and same-user access-token renewal. Session invalidation aborts outstanding reads and revokes the object URL. Employees use the profile menu with a generic icon. Theme, Security and Sign out are available from each workspace header.
- Manager URLs identify the selected branch. The verified employee session reads the bank’s current assignments before it opens branch content. Switching branches or renewing credentials starts a fresh branch scope.
- The backend reference is the [pinned Apex Bank backend tree](https://github.com/arvind-core/Apex-Bank-Backend/tree/6b9aad105e8c0955274c8422178f6fc39c6cb555). The public startup liveness probe is one-shot and silent on failure. Vite-exposed values are public. This app needs no local environment file.

## Customer workspace

- `/customer/dashboard` shows the bank snapshot with active balances, UPI availability, pending requests, recent activity, and card and loan dues.
- `/customer/loans` covers applications and products. My loans shows issued contracts, EMI schedules, and recorded payments. Email verification and an explicit final confirmation are required for due and advance payments, automatic EMI account changes, and early full closure. During the same verified session, an unconfirmed operation can be checked and its original response recovered within the bank’s 24-hour retention window.
- `/customer/accounts` shows all account statuses with server-side filters and pagination. Filters and loaded pages are retained briefly in memory for account detail navigation.
- `/customer/accounts/open` loads server eligibility and active branch options. The customer reviews the selected type and branch before confirming. The bank supplies the configured opening deposit and returns a receipt with the opening balance and default phone UPI status at opening.
- `/customer/accounts/:accountId` uses the opaque account UUID and shows the stored balance, branch details, and applicable lifecycle dates. Account controls let customers suspend an active account for up to 90 days or reactivate it during suspension or closure cooling. Both changes require an email code and a separate confirmation. Dashboard account status is effective at the server snapshot time. The list and details display the stored status supplied by their endpoints.
- Account details also show pending closure requests and temporary request history through each request’s bank-provided deadline. Customers with an eligible active account and a zero balance can review and submit a request with an optional reason. A customer can separately confirm withdrawal while the request is pending and valid. Only Manager approval starts closure cooling.

Balances and other amounts start hidden and can be revealed for the current customer workspace session. Account numbers stay masked. Debit cards use separate, email-verified disclosure controls where the bank makes them available. After an unconfirmed opening, check current accounts before retrying. A retry in the same verified SPA session uses the same request and idempotency key. Replay depends on backend retention. Reload or sign-out clears the request from memory. A fresh attempt starts with current account reads, eligibility and a new review.

For local integration, opening requires `CUSTOMER_ACCOUNT_HTTP_ENABLED`, an eligible synthetic customer, a valid positive funding configuration for the selected type, sufficient bank funding, an available branch and explicit positive `CUSTOMER_ACCOUNT_OPENING_RETENTION` on the backend. The Vite application has no opening-specific configuration.

Account controls require the customer sign-in prerequisites, `CUSTOMER_ACCOUNT_HTTP_ENABLED=true`, `JWT_ENABLED=true` and `OTP_CRYPTO_ENABLED=true` on the pinned backend. Use the direct `local` or `test` profile with `server.forward-headers-strategy=none`, synthetic customers, a configured customer OTP policy and an isolated test mailbox. With direct account HTTP enabled, the `local` profile runs the expiry worker every 30 seconds. The `test` profile leaves the worker off. The app refreshes account data at the displayed deadline. The backend determines when the status changes.

After an unconfirmed account change, check the account for its current status. The same verified SPA session can offer a deliberate retry with the original request and key within the bank’s 24-hour retention window. Reload and sign-out clear this request. A confirmed bank response survives a failed detail refresh within the session, and checking the account again uses reads only. Frontend tests intercept lifecycle traffic and do not verify actual email delivery, database reconciliation or backend scheduling.

Closure requests use the same verified customer sign-in and direct `local` or `test` account HTTP activation, with `server.forward-headers-strategy=none`, `CUSTOMER_ACCOUNT_HTTP_ENABLED=true` and `JWT_ENABLED=true`. Creation also requires the bank’s configured positive closure request validity. Creation and cancellation require no additional email code. Customer reactivation during cooling keeps its existing email verification. The dashboard preview also requires `CUSTOMER_PROFILE_HTTP_ENABLED=true`. There is no closure-specific frontend setting.

After an unconfirmed closure action, **Check again** reads the bank’s current state. While the verified SPA session remains open, a lost creation can offer a deliberate retry after fresh eligibility and request checks, using the original submission and key for at most 24 hours from the first dispatch. Reload and sign-out clear that recovery material. Cancellation sends one DELETE per confirmation. A missing request after an interrupted cancellation leaves the outcome unconfirmed.

Customers can expand **Branch transfer** in account details to select another active branch, review an optional reason and submit a request. The panel tracks both Manager approvals, scheduled migration, the bank’s final decision and past requests. Customers can cancel while either approval is pending and the bank’s deadline allows it. Cancelled requests stay in history. The account number stays masked and the account details response controls the displayed routing after migration.

Branch transfers use the same verified customer sign-in and direct `local` or `test` account HTTP activation as closure. Both branches must be active and have different authorized Managers. The bank requires a valid transfer approval policy. Background execution additionally requires Account and Organization activation. The frontend displays the bank’s planned time and refreshes once when it is reached. Migration depends on the backend worker and its execution window.

A submission receipt records when the bank accepted the request. The latest request and account reads show current progress and routing. After an interrupted action, **Check again** uses only reads. A lost submission can be deliberately replayed with its original body and key within 24 hours of the first dispatch if fresh checks still support it. Sign-out and reload clear this private replay material. Cancellation sends one DELETE per explicit confirmation.

## Customer UPI management

`/customer/upi` is available from the dashboard, Accounts and account details. It shows the bank-managed default phone address and its destination, custom addresses grouped by account, and UPI PIN actions. Customers can review destination changes, create a lowercase custom prefix, choose a custom primary for an active account, and remove custom addresses from active, suspended or cooling accounts. Removing an address that backs outgoing schedules requires a second confirmation with the bank’s observed count. The destination, availability and custom primary come from refreshed bank records.

`/customer/pay` supports reviewed account and IFSC, own-account, UPI ID and phone transfers. It also links to beneficiary management, money requests and scheduled payments. The bank determines eligibility and returns payment quotes and receipts.

For live local testing, use an eligible synthetic customer on the pinned backend with the direct `local` or `test` profile and `server.forward-headers-strategy=none`. Enable `CUSTOMER_ACCOUNT_HTTP_ENABLED`, `JWT_ENABLED`, `LOGIN_ENABLED`, `LOGIN_HTTP_ENABLED`, `SESSION_ENABLED`, `SESSION_HTTP_ENABLED` and `OTP_CRYPTO_ENABLED`. The dashboard also uses `CUSTOMER_PROFILE_HTTP_ENABLED`. Configure `UPI_BANK_SUFFIX`, the backend’s custom UPI policy, customer email OTP policy and delivery to an isolated mailbox. PIN actions require a separate Base64-encoded 32-byte `UPI_PIN_PEPPER` on the backend. Keep the pepper, signing keys and email credentials out of Vite.

**Check again** reads current bank state even when a write result was lost. An uncertain creation can offer a reviewed retry with the same key and lowercase body within 24 hours of the first dispatch, while the verified SPA session and current bank evidence still support it. Sign-out and reload clear the retry. A new primary, remap or removal attempt always requires a new review. Confirmed bank receipts remain visible when reads fail, while stale records carry a warning.

Setup, change and reset share one customer-level UPI PIN. After email verification, the customer separately confirms completion. The bank has no PIN-status endpoint. An uncertain completion retires the attempt and requires a deliberate new action. The frontend keeps PINs, codes and verification references in transient private memory and clears them when the action ends, expires or leaves the page.

UPI Vitest tests use the real session coordinator with synthetic bank results to exercise validation, freshness, recovery and private PIN state. Playwright runs the production preview through the actual Axios transport with intercepted bank traffic on desktop and mobile Chromium. Those runs do not verify live cookie rotation, email delivery, configuration, scheduling or database writes.

## Customer debit cards

- **Cards** lists current and previous debit cards in bank order. Customers choose an owned account, review an issuance request and activate the card the bank issues.
- Card details show effective status, expiry, usage controls and the four INR limits. Account-wide monthly usage includes purchases from earlier cards. Card-specific transaction history stays available for readable previous cards. The dashboard links to the owning card for validated pending debit-card limit requests.
- Card actions support activation, PIN setup and change, temporary block and unblock, lost or stolen reports, usage controls, limit requests, and replacement. The bank determines eligibility and when verification or manager review applies. Customers explicitly confirm an action after email verification.
- Simulated purchases use the debit-card PIN. The bank returns the posted amounts, fee, balance after purchase and transaction reference. After an interrupted keyed action, check bank records before a deliberate retry with the original key. The bank retains qualifying keys for 24 hours.
- Card number and CVV have separate default-off backend switches, `CARD_NUMBER_REVEAL_ENABLED` and `CARD_CVV_REVEAL_ENABLED`. Each field needs its own fresh email verification and current eligible customer session. The credential is visible for at most 30 seconds and is cleared when hidden or when the verified scope ends. An interrupted disclosure requires a new attempt.

Live local integration requires the pinned backend’s direct `local` or `test` HTTP setup with customer account HTTP, JWT, login, session and OTP enabled. Pending requests also require customer profile HTTP. The bank needs synthetic customer, account and card configuration, the corresponding backend-only card credential material, and an isolated mailbox. Disclosure availability also depends on the field’s backend keys and switches.

Vitest checks the card request and response contracts, session isolation and recovery. Desktop and mobile Chromium exercise issuance, verification, servicing, pending limits, replacement, purchase receipts and paginated history against intercepted bank responses. Disclosure tests cover separate attempts, resend timing, expiry, navigation and sign-out with synthetic credentials and capture disabled. Live email delivery, postings, session enforcement and credential disclosure remain unverified.

## Customer self-service

- **Profile & settings** in the customer menu opens `/customer/profile`. Customers can edit their nickname and manage a static JPEG, PNG or WebP photo up to 2 MB. Legal name and address changes use `/customer/profile/changes/new` and `/customer/profile/changes/:requestId`. The bank checks branch eligibility, decides which requests are visible and applies approved changes.
- Mobile changes replace the default phone UPI identity. The bank reports affected scheduled payments and requires consent before verification. Primary email changes verify both addresses and require a new sign-in with the User ID. `/customer/profile/preferences` covers marketing email, non-critical Telegram alerts and Telegram linking. Critical alerts remain mandatory.
- The bell opens a preview. `/customer/notifications` and `/customer/notifications/:notificationId` support filtering and explicit read actions. A transaction UUID opens History for reference lookup. Delivery and financial status come from separate bank records.
- `/customer/pending-requests` uses the bank’s paged snapshot for all nine request types. Closure, branch transfer, money request and scheduled payment details use `/customer/pending-requests/:requestType/:requestId` with `account-closure`, `branch-transfer`, `money-request` or `scheduled-payment`. Other entries open their own workflows. Each action checks current eligibility. The profile and dashboard expose no customer score history.

For isolated integration use backend `6b9aad105e8c0955274c8422178f6fc39c6cb555`, direct `local` or `test`, `server.forward-headers-strategy=none`, synthetic customers, an isolated mailbox and the login, session, JWT and OTP switches above. Enable `CUSTOMER_PROFILE_HTTP_ENABLED` for profile and photos, and `CUSTOMER_ACCOUNT_HTTP_ENABLED` for owned accounts, pending requests and the dashboard. Mobile verification uses profile HTTP and OTP. Primary email uses `CUSTOMER_EMAIL_CHANGE_HTTP_ENABLED`, JWT and OTP. Telegram uses `TELEGRAM_LINK_HTTP_ENABLED`, profile HTTP, JWT and OTP. The inbox uses `NOTIFICATION_HTTP_ENABLED` for `apexbank.notification.http-enabled`. Photo storage, grants and provider credentials belong to the backend.

Run `npm test` and `npm run test:e2e -- tests/e2e/self-service.spec.js` with the locked Chromium installation. The browser fixtures intercept banking calls, use synthetic challenges and generate a local test image. They check the Telegram link without opening it. For interrupted writes, check current bank records first. Deliberate retries retain the original key and payload in the verified SPA session. Photo and mobile recovery use a 24-hour limit, including the original mobile proof reference. Profile submissions use the bank’s 91-day retention and may return a later decision. Reload or sign-out clears private recovery material.

## Manager workspace

- Sign in at `/employee/login`. The Manager dashboard opens a sole assigned branch or prompts for a selection when several are assigned. A branch URL keeps the selection across reloads.
- The branch dashboard and work queue show current pending requests. Financial Movements lists bank postings for branch funds and customer deposit positions. The queue links to all seven review types.
- Customers & Search opens local customer records and masked accounts. Customer Activity shows posted account effects recorded in the selected branch. Account controls support reviewed suspension and reactivation.
- Profile change, account closure and branch transfer reviews open from branch lists or linked pending work. Decisions require a fresh branch and record check and explicit confirmation. An interrupted action can be checked within the verified branch scope using its original key. Branch transfer approval reports the bank’s current stage or scheduled execution time.

- Loan reviews support rejection, immediate disbursement and revised offers. The bank supplies frozen terms, eligibility and EMI previews. An insufficient-funds receipt leaves the application pending. After funding, a new decision requires fresh checks.
- Credit card applications and debit and credit card limit requests have separate filters and review forms. Funding requests show the branch’s original request and Admin decision. Each branch can have one pending funding request.
- The bell and profile menu open the Manager inbox. Notification visibility follows the verified identity and current assignments. Security opens the employee password workflow.
- The verified session retains an unresolved loan decision for up to 91 days and a limit decision or funding submission for up to 24 hours. Explicit recovery uses the original body and key. The backend’s credit card application decision has no replay receipt. An uncertain decision stays locked for the login and requires reconciliation with bank operations.

Local integration uses the backend’s direct `local` or `test` profile, organization HTTP activation, customer account HTTP activation and a verified synthetic Manager with an active branch assignment. The inbox uses `NOTIFICATION_HTTP_ENABLED`. The Playwright Manager tests use intercepted backend responses for both Chromium projects.

## Admin organization workspace

Admin sign-in opens the bank-wide workspace. Organization links to branch records, initial funding through branch creation, operational details, Manager assignments and consolidation. Personnel links to Manager records, lifecycle actions, employee provisioning and invitation replacement. The profile menu provides the authenticated account reference and existing password-change workflow.

Branch creation uses the bank’s configured allocation. The creation screen can show the current amount and its configuration version when the bank provides them. A confirmed creation receipt records its original opening position separately from current branch records. Save the consolidation status link from the acceptance receipt to check processing later, including after branch closure. The bank controls scheduling, migration and settlement.

Provisioning, re-enrollment and invitation replacement require the current Admin password and a code sent to the Admin’s own email. An employee must accept their invitation to establish credentials. A committed provisioning receipt confirms the bank action. The bank handles email delivery separately.

The verified login keeps unresolved organization requests and confirmed receipts in memory. Explicit recovery for consolidation and provisioning uses the original key while its 24-hour receipt window can still be established. An unconfirmed branch creation stays locked because the deployment chooses its retention period and the API does not publish it. For unconfirmed branch details, assignment and deactivation updates, review the current bank record and reconcile the original outcome with bank operations. Sign-out or a full reload clears the local journal.

Local Admin integration requires the pinned backend’s direct local or test profile, JWT, employee security HTTP and Organization HTTP activation, with a verified synthetic Admin. Use an isolated mailbox, an eligible Manager and configured opening allocation and Central Ledger funds for branch creation. Enable notification HTTP for the inbox and the separate Manager reactivation HTTP switch for re-enrollment. The browser tests intercept responses. Live cookie rotation, invitation delivery and worker execution require the running backend.

## Admin finance and funding

The Admin dashboard and Finance show current positions separately from posted activity. The bank supplies the default 30-day India reporting period. Apply an inclusive range of up to 366 days to the overview, branch reports and financial activity. The directory includes closed branches. Activity distinguishes attempted amounts from successful postings. Match transaction references to Central Ledger history, including funds returned at consolidation.

Central Ledger supports reviewed simulated capital injections. Use a positive backend `CENTRAL_LEDGER_INJECTION_RETENTION` duration. The API omits the deployment's retention period. An uncertain injection locks further injections in the verified login. Check position and history and reconcile with bank operations. A matching movement alone cannot prove the original outcome.

Funding requests default to pending. The bank retains the original requesting Manager across replacements. Approval uses the current `branchFundingPolicy` limits and can exceed the request. The settings endpoint reports the bank configuration version. The decision receipt records the effective funding policy version. Rejection requires a reason and creates no financial posting. An insufficient Central Ledger response records a failed attempt and leaves the request pending. Check capacity and review a new attempt with a new key. Unconfirmed decisions offer explicit recovery with the original body and key inside a conservative 24-hour window. Sign-out or reload clears the in-memory journal.

The pinned inbox exposes `/admin/branch-funding-requests` for pending funding notices. This opens the pending directory even beyond ordinary notice expiry. Direct detail navigation requires the backend to supply the request UUID in the authorized notice projection or its deep link.

Use backend `6b9aad105e8c0955274c8422178f6fc39c6cb555` with a direct `local` or `test` profile, `server.forward-headers-strategy=none` and the same-origin development proxy. Enable JWT, login, OTP, session enforcement, employee OTP and employee security including employee HTTP (`EMPLOYEE_AUTH_HTTP_ENABLED`). Configure the employee policies, Redis admission, an isolated mailbox and a synthetic eligible Admin. Enable `ORGANIZATION_HTTP_ENABLED` for funding and policy reads and `CENTRAL_LEDGER_HTTP_ENABLED` for ledger routes. The dashboard requires both. Use the default Asia/Kolkata business zone, valid branch financial positions, configured funding limits and sufficient simulated capital. Enable `NOTIFICATION_HTTP_ENABLED` for the inbox.

The tests use synthetic, intercepted responses. Live accounting, session cookies, workers and delivery require separate backend integration.

## Admin configuration, loan products and audit

Bank Configuration displays all supported bank policies, their current state and the shared configuration version. Edit typed fields, review the change and enter a reason before confirming. History shows the bank’s revisions and older pages. A confirmed update receipt retains its original version. The setting screen refreshes the current policy separately.

Loan Products supports a bank-ordered directory, creation, term changes and activation or deactivation. The product code is permanent. Deactivated products remain available to Admins and existing loans retain their terms. Audit & Exports supports exact metadata filters, India Standard Time inputs and sanitized status details. The requesting Admin can open the temporary CSV for up to 15 minutes after acceptance. Exports are limited to 5,000 rows and 5 MiB of UTF-8 data.

The backend retains configuration update receipts for 24 hours for the keyed policies. Debit and credit card policy updates use the shared version and have no replay receipt. After an interrupted card policy update, check current policy and history and reconcile with bank operations. A configuration write with an unresolved outcome locks other policy edits in that login. Loan product writes and export acceptances also support explicit recovery with their original key and body inside 24 hours. An export replay returns the same job and its current status without extending access. The recovery journal stays in memory and clears on sign-out or reload.

Use pinned backend `6b9aad105e8c0955274c8422178f6fc39c6cb555` with the same direct local/test employee sign-in, JWT and Organization HTTP activation described above. Initialize the active bank configuration singleton through authorized backend setup and use synthetic Admins, products and audit events. The export scheduler runs in direct `local` when started with `--apexbank.audit.export-worker-enabled=true`. The `test` profile excludes that scheduler. Keep backend credentials and setup outside Vite. The frontend exposes policy editing, temporary CSV access and read-only history.

The frontend tests use source-derived synthetic responses in desktop and mobile Chromium. Live worker execution, cookies, database and audit accounting, and CSV streaming require isolated backend integration.

## Verification

| Command                | Checks                                                              |
| ---------------------- | ------------------------------------------------------------------- |
| `npm run lint`         | ESLint with zero warnings                                           |
| `npm run format:check` | Prettier                                                            |
| `npm test`             | Vitest unit, component and isolated loopback proxy tests            |
| `npm run build`        | Vite production bundle                                              |
| `npm run test:e2e`     | Fresh production build and Chromium desktop/mobile Playwright suite |
| `npm run verify`       | Lint, formatting, unit tests, build and browser tests in order      |

Install the locked Chromium before the first browser run with `npx playwright install chromium`. The browser suite runs desktop and mobile Chromium against the production preview. It intercepts backend traffic for authentication, liveness, customer avatars, session transitions, customer financial views and account opening. Automated axe checks cover sign-in, registration, OTP, populated customer screens and opening selection, review, receipt and recovery. Web Locks, site storage, secure-context Web Crypto and browser JPEG decoding support the corresponding session and avatar features. The proxy test starts its own IPv6 stub on an ephemeral port. Neither suite needs a live backend. Live integration requires an explicitly authorized isolated backend and a local test mailbox. The pinned backend uses direct local/test activation for authentication features. Enable the documented JWT, OTP, login, session and workflow switches for the audience under test. Customer financial views also require `CUSTOMER_ACCOUNT_HTTP_ENABLED` and the dashboard requires `CUSTOMER_PROFILE_HTTP_ENABLED` under the documented direct local/test activation. Employee acceptance and recovery require provisioned synthetic employee fixtures. Live avatar checks require an available photo provider and a synthetic customer with a photo. Screen-reader review and non-Chromium engines remain unverified.

Intercepted closure tests cover creation, cancellation, history pagination, Manager changes, deadlines, access loss, recovery and late responses. Closure browser tests also cover keyboard review, confirmation focus, axe checks and narrow and wide layouts in both themes.

Branch transfer tests use synthetic accounts, intercepted responses and the real frontend session coordinator. They cover reviewed submission, cancellation races, approval and execution states, routing refresh, replay, denied access, raw reason validation and parsing of bank projections. Chromium tests exercise keyboard review, focus, both themes and narrow screens. The pinned backend integration tests exercise branch approval, relocation and settlement. A live browser run through the scheduled migration window remains outstanding.

Frontend CI uses these checks on every branch push and on pull requests targeting `main`. The workflow uses a hosted Ubuntu runner, the locked npm dependencies and Chromium. Build output, traces, screenshots and browser reports are ignored by Git.

### Read-only live smoke

Build backend commit `6b9aad105e8c0955274c8422178f6fc39c6cb555` with Java 25 and its Maven Wrapper in a disposable checkout. Use fresh PostgreSQL 17, Redis 7.4 and Mailpit v1.33.1 containers with unique names, unused loopback ports and a fresh database. The verified setup used `127.0.0.1` ports `15432` for PostgreSQL, `16379` for Redis, and `11025` and `18025` for Mailpit SMTP and HTTP. Keep backend secrets in private local configuration. Use the direct `local` profile with `server.forward-headers-strategy=none`, bind the backend to `[::1]:8080`, and run `npm run dev` for the frontend on `127.0.0.1:8080`. See the [pinned backend’s isolated Mailpit setup](https://github.com/arvind-core/Apex-Bank-Backend/blob/6b9aad105e8c0955274c8422178f6fc39c6cb555/README.md#isolated-mailpit-and-telegram-smoke-test) for container setup. For authenticated workflows on a fresh database, follow the backend’s [local bank policy initialization](https://github.com/arvind-core/Apex-Bank-Backend/blob/6b9aad105e8c0955274c8422178f6fc39c6cb555/README.md#local-bank-policy-initialization) after Flyway migrates the database. The Telegram steps apply only when testing an authorized Telegram provider.

After confirming both listeners belong to the disposable environment, run:

```sh
APEX_LIVE_DISPOSABLE=1 node tests/live/smoke.js
```

This opt-in command checks direct backend liveness, the browser’s startup probe through Vite and the bank’s documented anonymous denial on the API proxy. It fails when either listener is missing or the response differs from the pinned contract. It uses unauthenticated GET requests and runs Chromium with artifact capture disabled. Authentication, bank workflows, provider integrations and background workers need separate checks in the isolated environment.

Separate live Chromium checks covered Mailpit customer registration, Customer and employee sign-in, refresh cookie rotation, Customer sign-out across two tabs, password recovery, and nickname persistence with photo storage disabled. The banking checks covered employee provisioning and invitation acceptance, capital injection and funded branch creation, the assigned Manager dashboard, Savings and Current account openings, a posted own-account transfer and its exact balances, and email-verified UPI PIN setup. After a deliberately interrupted account-opening response, the browser found the committed account through authorized reads and sent a single opening attempt.

Admin checks also covered all 18 configuration categories and 26 policy projections, a keyed policy change and its history, and a populated CSV generated by the local audit worker and downloaded through the Admin UI. A second Admin was denied access and the original export expired on the bank’s clock. The live loan flow covered product activation, the Customer’s EMI preview and email-verified application, approval by the assigned Manager, and the disbursement in the Customer’s account and loan portfolio. Debit card issuance, OTP activation and number disclosure were exercised in Chromium.

In the live branch funding check, the assigned Manager requested ₹21.31 and the Admin approved ₹25.19. Both workspaces showed the approved status and amount. Authorized reads and the two movement tables matched the decision receipt’s transaction reference to one Central Ledger decrease and one branch funding increase of ₹25.19 each. The before and after positions reconciled to the paise.

Live debit and credit card number and CVV disclosures each required a separate Mailpit email code and returned only the requested field. The debit number cleared on Hide and the debit CVV cleared after 30 seconds. The credit number cleared on navigation and the visible credit CVV cleared when another tab signed out and revoked the shared session. The check inspected browser storage and request logs with screenshot, trace and video capture disabled. After the bank returned HTTP 429 for OTP issuance, testing resumed with the same Customer after the 15-minute window elapsed.

The pinned backend’s separate integration tests covered branch funding, credit-card billing, loan servicing and statement delivery and download using its test storage adapter. Live photo and statement storage, Telegram and scheduled worker windows require their own provider or timing setup.

To verify branch migration on the bank’s clock, use two synthetic branches with distinct assigned Managers and a funded source account. Submit and approve the account transfer through the Customer and both Manager workspaces, then record its scheduled time. Keep the isolated `local` backend running through the scheduled 02:00–04:00 Asia/Kolkata window. Reopen the transfer and check the final status, destination branch and posting references. Use the same window to check an Admin branch decommissioning job and its final settlement references. See the [pinned backend’s branch workflow instructions](https://github.com/arvind-core/Apex-Bank-Backend/blob/6b9aad105e8c0955274c8422178f6fc39c6cb555/README.md#account-branch-transfer-requests).
