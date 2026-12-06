# Trustpilot review invitations

## Trigger and coverage

HearthAway invites students to review the **booking service** seven days after the first recorded property booking outcome. A booking qualifies when its Firestore document is created as `Confirmed` or `Cancelled`, or changes from a non-final status to either. Use these outcomes consistently for real booking attempts, including cancellations and complaints. The function ignores satisfaction, agent, partner and review history. It handles both CRM booking creation and edits. It starts at the configured UTC cutoff and does not backfill.

| CRM event | What it captures | Coverage |
| --- | --- | --- |
| Property booking outcome | HearthAway's work on the booking | Confirmed and cancelled attempts in the booking ledger. Payment verification alone can set the student's stage to Booked without recording a property booking outcome. |
| Student move-in status | The move-in and early stay | Occurs later and may be missing. A moved-in-only trigger would exclude cancelled bookings and students with move-in problems. |

Before activation, confirm Finance records the outcome in the booking ledger for each genuine booking attempt, including unsuccessful attempts, and reuses the same Firestore document for edits. Ask the team to reconcile attempts that bypass that ledger. Different booking documents for the same transaction can each trigger a request. Keep pre-booking enquiries and synthetic records out of the production booking ledger.

## Trustpilot Business

1. Open the Business account for the existing HearthAway profile. Check the domain, subscription, remaining invitation allowance and whether Automatic Feedback Service (AFS) is available. Trustpilot publicly lists 50 automated invitations per month on Free, 300 on Plus, 1,000 on Premium and unlimited on Enterprise. Free includes AFS. Customized invitation templates are listed for Premium and Enterprise. HearthAway's actual plan and remaining allowance still need account verification. The integration uses AFS by email and requires no Trustpilot API module. [Free plan setup](https://help.trustpilot.com/s/article/Getting-started-with-Trustpilot-s-Free-plan?language=en_US) · [Plan comparison](https://business.trustpilot.com/pricing)
2. Go to **Get reviews → Automatic Feedback Service** and copy the unique AFS address. If the account offers AFS trigger-domain restrictions, allow the verified domain used for the trigger emails. In **Get reviews → Invitation settings → Email settings**, select the English service review template, use HearthAway as the display sender and set a monitored reply-to address if available. Select the appropriate English landing page for HearthAway. In **Timing and frequency**, set a **7-day delay** and disable invitation reminders. Check any repeat-customer frequency rule against the one-invitation-per-booking policy. Disable overlapping invitations for the same booking in other tools. [AFS developer workflow](https://help.trustpilot.com/s/article/How-to-use-Automatic-Feedback-Service-AFS-to-collect-reviews-throughout-your-customer-journey?language=en_US) · [Business guidelines](https://corporate.trustpilot.com/legal/for-businesses/guidelines-for-businesses/feb-2026)
3. Compare all eligible booking outcomes plus any other invitation traffic against the monthly allowance before launch and monitor it in **Get reviews → Invitation history**. Trustpilot applies the plan limit. If capacity is insufficient, agree on an impartial cohort policy before enabling or leave the trigger disabled. This patch submits every eligible outcome and has no overflow queue or sampling. Avoid manual selection by satisfaction or booking outcome. [Best practices](https://help.trustpilot.com/s/article/Best-practices-for-creating-review-invitations?language=en_US)

### Neutral invitation text

Use Trustpilot's standard service-review template if custom templates are unavailable. If customization is enabled, insert the recipient name and review button through the template editor.

**Subject** · How was your experience with HearthAway?

Hi [first name],

If you'd like to, please share an honest review of your experience with HearthAway on Trustpilot. Your feedback helps us understand what worked and what we could improve.

[Leave a review on Trustpilot]

Thanks,

The HearthAway team

## Configuration and activation

1. Run `npm ci --prefix functions/trustpilot` with Node 22. Use an isolated Firebase project and synthetic records for prelaunch verification. A deployed second-generation Firebase function requires Blaze. Confirm billing is already enabled and use the existing approved Firebase delivery process. [Firebase deployment requirements](https://firebase.google.com/docs/functions/get-started) · [Named databases](https://firebase.google.com/docs/firestore/manage-databases)
2. Configure a Resend sending-only API key scoped to a verified sending domain. This is the mail transport for the AFS trigger message. Trustpilot delivers the invitation. Create the two secrets for the selected project. Paste values at the prompts.
   ```sh
   firebase functions:secrets:set TRUSTPILOT_AFS_ADDRESS --project PROJECT_ID
   firebase functions:secrets:set TRUSTPILOT_RESEND_KEY --project PROJECT_ID
   ```
3. Copy `functions/trustpilot/.env.example` to `functions/trustpilot/.env.PROJECT_ID`. Set `TRUSTPILOT_FIRESTORE_DATABASE` to the CRM's database ID (`firestoreDatabaseId` in the target environment's client config), `TRUSTPILOT_FUNCTION_REGION` to a supported region for that database location and `TRUSTPILOT_FROM_EMAIL` to the verified sender address. Confirm the function's runtime service account has Firestore data read/write access and access to those two secrets. Leave `TRUSTPILOT_START_AT=disabled` for the initial deployment.
   ```sh
   firebase deploy --only functions:trustpilot --project PROJECT_ID
   ```
4. Before enabling, verify whether HearthAway has existing exclusions for review contact and load them as needed. The server checks `trustpilotSuppressions/{sha256}` for the UTF-8 SHA-256 hex digest of each lowercased, trimmed email. Create one empty doc per suppressed email using authorized Firebase admin access. Remove the entry only when the contact is again eligible. For any invitation already queued in Trustpilot, handle cancellation in Invitation History directly. The Firestore client rules deny access to the suppression list and delivery ledger.
5. Run the synthetic suite below. Live AFS receipt and template delivery require separate approval for an end-to-end test with a HearthAway-controlled test mailbox. Once rollout is approved, set `TRUSTPILOT_START_AT` to the intended UTC launch time in ISO format ending in `Z` and redeploy the same codebase. To pause, reset it to `disabled` and redeploy. Review any invitations already queued in Trustpilot separately.

## Verification and reconciliation

```sh
npm ci --prefix functions/trustpilot
firebase emulators:exec --only firestore --project demo-hearthaway-qa --config firebase.emulators.json 'npm --prefix functions/trustpilot test'
```

- The suite uses synthetic bookings and contacts, the local Firestore emulator and a fake mail transport. Never seed the production CRM to test review invitations.
- Watch the private `trustpilotInvitations` collection. `submitted` means Resend accepted the trigger email. Look up the document ID in Trustpilot's Invitation History as the invitation reference to verify that Trustpilot queued or sent it. Also check Resend if the reference is missing from Trustpilot.
- A transaction tracks one reference per booking document. The same reference is a Resend idempotency key. Transient and ambiguous errors are retried within 23 hours of the booking event, inside Resend's 24-hour window. The ledger stores a payload fingerprint during retries so a changed contact or sender does not reuse the key with a different message. It stores no plaintext student contact. [Resend idempotency](https://resend.com/docs/dashboard/emails/idempotency-keys)
- Review any `needs_review` records and `pending` entries older than 23 hours. Compare the matching reference in Trustpilot and delivery in Resend before any operational resend. A configuration or contact issue can require manual reconciliation. Preserve ledger entries to prevent duplicate invitations after retries, configuration changes or CRM edits.
