# Regional checkout · test only

Pair the Shinrabansho branch with the matching v0-hearthaway branch. This extends feature/secure-payments. Preserve the existing one-off checkout. Neither branch authorises production.

## Configuration

Use an isolated emulator or approved Firebase staging configuration as described in docs/online-payments.md. Use a trusted ERP host, not PAY_ONLY or pay.hearthaway.com. Set PAY_REGIONAL_ENABLED=1 on the ERP and NEXT_PUBLIC_ONLINE_PAYMENTS=1 for navigation. Keep the signing secret stable. Use test Razorpay credentials only. Point test webhooks to /api/pay/webhook on the ERP. The website needs only HEARTHAWAY_PAYMENT_ORIGIN set to the bare HTTPS origin of the ERP. Never put admin credentials on the website.

Visit /shinrabansho/payments on the ERP as an active admin. Finance has read access. Initial server defaults are GBP 299, EUR 299, AUD 599, SGD 499, USD 399 and AED 1,399. Blank fee disables a region. Save prices to persist them. Coupons are scoped to region and currency. For GBP, EUR and USD, the admin can generate fixed-final-amount coupons with 100, 150, 200, or 250 as the payable amount. Codes are generated individually and only become active after saving. The customer uses the permanent regional page without an account or personal payment link. Expiry is entered in IST. All stored prices are integer minor units.

Use /pay or /pay/{uk,europe,australia,asia-pacific,north-america,uae} on the website. Quotes use Frankfurter v2 reference rates per review, rejecting observations at least five days old. INR uses parity. No markup. Quotes last 15 minutes. The order transaction rechecks the configuration and reserves coupon capacity. Only a verified capture can mark the order paid. Never copy online payments into the manual ledger without reconciliation.

## Release gates

Run sh tests/run-regional.sh in each repository after dependency installation. Remove untracked .regional-test build output after use. These tests simulate Firebase and the gateway. Verify with real staging Auth roles, Firestore rules and concurrency, test orders, callbacks, delayed and repeated webhooks, refunds and mobile checkout. Review FX policy, terms, contact data retention, response redaction, proxy rate limits and transaction pagination. Confirm the existing price and coupon history with finance before activation.

A timed-out gateway call leaves the order reserved. Failed or abandoned orders can still capture. Do not release reservations based solely on a browser timeout. Match the receipt (payRequests document ID) and order with gateway records, review unmapped webhook deliveries and reconcile before releasing any hold. Automated recovery and settlement reconciliation are outstanding. Validate the named database rules and restrict admin credentials. Live keys remain blocked. No live charge has been tested.
