# HearthAway online payments

Review branch for Shinrabansho. No DNS, hosting, project, database, rules, inventory or main site changes are required for local evaluation. Live Razorpay keys are rejected. No credentials belong in Git.

## Architecture and access

The ERP already has a named Firestore database, Firebase sessions, authoritative role assignments and a manual finance ledger. The existing ledger uses verification and booking accounting semantics that do not represent gateway events. Online collections use separate documents in the same database, visible in **Online payments** at `/collections`. Do not also enter them in the manual ledger without reconciling double counting. No student, lead, booking, commission or property writes occur in the payment API.

The API verifies Firebase ID tokens and revocation, checks active profiles and resolves role assignments before claims and legacy roles. Admins configure settings, discounts and prices, override fees, cancel or expire links and initiate refunds. Finance can view all requests and issue links. Management, including mapped legacy sales staff, can issue service requests and read their own requests. Booking selection remains restricted to finance and admins. Staff can use their assigned or unassigned coupons up to the configured limit. Non-admin staff default to zero sales discount. Customer-entered public offers use their own eligibility rules. Staff discount approval is snapshotted at issuance. The customer's identity for a restricted coupon is the linked student. Anyone holding the URL can pay for that student.

The existing default denial in firestore.rules covers all new collections. Verify this on the actual named database before staging. Admin SDK access bypasses client rules. Use a tightly scoped server identity with only the necessary Firestore and Auth user lookup access. Review hosting access, log retention and redaction of /p/* URLs. Avoid tracking, URL previews and third-party analytics on checkout. The public response includes first name, reference, description, terms, monetary summary and payment state. Use a non-sensitive public reference.

## Local verification

Use Node 22 or 24, Java 21 and the repository dependencies. Install with Bun using the lockfile or use the same npm install command as CRM CI. Start the existing disposable emulators with `npm run staging:emulators` and seed with `npm run staging:seed`. Run `npm run test:payments` against those local emulators only. The tests write fixture terms and coupons, mock gateway and FX calls and do not require credentials. Restart with fresh emulator data before other QA. Run `npm run lint` and `NEXT_PUBLIC_FIREBASE_MODE=emulator npm run build`.

For local web verification export the following in the dev server process and run `npm run staging:web`.

    FIRESTORE_EMULATOR_HOST=127.0.0.1:48081
    FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:49199
    PAY_ORIGIN=http://127.0.0.1:4329
    PAY_TOKEN_SECRET=<random secret of at least 32 bytes>

Use one stable token secret per environment. Changing it invalidates shared links. The signing key is required before issuance. Supply separate server-only RAZORPAY_KEY_ID (rzp_test_ prefix), RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET for real test-mode checkout. Never reuse production secrets. The browser receives the public checkout key only. No card details pass through Shinrabansho.

## Review and staging

1. Use existing approved staging configuration if available. Do not create a new project. Otherwise keep verification on emulators. For existing isolated staging use NEXT_PUBLIC_FIREBASE_MODE=staging, the existing NEXT_PUBLIC_FIREBASE_STAGING_CONFIG, and PAY_SERVICE_ACCOUNT as server-only Firebase Admin JSON for that same project. Set NEXT_PUBLIC_ONLINE_PAYMENTS=1 for staff navigation and PAY_ORIGIN to an approved HTTPS staging checkout origin. Never point staging at pay.hearthaway.com. Keep the production database switch PAY_ENABLE_PRODUCTION_DB unset. A separate reviewed change is required for live keys.
2. The same Next.js build supports an ERP host and a dedicated pay.hearthaway.com host. Middleware limits the latter to public payment routes and assets. PAY_ONLY=1 applies the same isolation to a dedicated preview deployment. Keep this flag off on the staff host. Check host routing and protected preview access before registering a webhook. Do not send real student data to a test gateway.
3. Have an admin enter approved payment and refund terms. Confirm the support mailbox, service name, separate GBP and EUR 300 prices, AUD price, seller allowances and quote lifetime. AUD starts disabled. The default is 15 minutes with no markup. Rates are daily ECB reference quotes via Frankfurter, not intraday trading rates. Unavailable or stale data blocks new quotes. Fees are stored in minor units, rates in millionths of INR per major unit, percentages in basis points, timestamps in milliseconds. Server calculations round half up. The customer reviews any new quote before payment.
4. On the existing account use test mode and automatic capture. Register `/api/pay/webhook` for payment.captured, order.paid, payment.failed, refund.processed and refund.failed with the matching test webhook secret. Verify INR limits, redirect flows, mobile UPI return, dismissal, failures, retries, duplicate and delayed events, signed callbacks and partial and full refunds on actual devices. Check that failed attempts cannot override captures. A browser callback alone never marks a payment paid.
5. Independently review the implementation, financial controls, applicable terms, tax and FX treatment, IAM, data retention and reconciliation before any production or DNS change. Reconcile any already-issued Razorpay links separately. Do not collect twice.

## Reconciliation

- payRequests holds the student association, immutable issued terms, pricing and order state. payOrders and payTransactions map gateway IDs to one request. payEvents deduplicates delivery by entity and outcome. payAudit contains server-created snapshots and events. payCoupons and nested usage counters reserve capacity in the same transaction as the order claim. payServices, paySellers and payConfig store policy. payLimits stores minute counters keyed by hashed identifiers.
- An order is claimed before external I/O. Never retry an ambiguous create or refund as a new request. If creation stalls, look up the receipt in Razorpay and match the amount, currency and gateway ID against audit history. Escalate to finance for a reviewed, audited repair. No automatic retry issues a second charge. Refund submission similarly holds the balance until a signed event arrives. A failed refund needs investigation before retry.
- Expiry blocks starting another checkout. Razorpay may still settle an already opened checkout. Inspect late captures and reconcile before replacing a link. Coupon reservations count against limits even after abandonment because the order may still settle. Only confirmed payments count as redemptions in reports. Review unused reservations manually with gateway evidence before releasing any capacity. Do not delete audit records.
- Overview totals are gross, grouped by request creation date (UTC filters). Refunds are separate. The current dashboard loads the permitted request set on demand. Benchmark Firestore read cost, response size and pagination needs before high volume. Set up alerting for unresolved claims, webhook failures and mismatches with the gateway settlement report before launch.
