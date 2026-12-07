## SOP-01: Production Outages & P0 Bugs (Code: ERR_502 / P0-OUTAGE)
- Priority: Always classify as `urgent`.
- SLA: Acknowledge within 15 minutes; update every 30 minutes until resolved.
- Owner Team: `platform-eng`.
- Reply Rule: Apologize briefly, confirm engineering is investigating, and NEVER promise an exact fix time or ETA.

## SOP-02: Security Vulnerabilities & Data Breaches (Code: SEC-901)
- Priority: Always classify as `urgent`.
- SLA: Escalate immediately; do NOT discuss vulnerability details over standard email.
- Owner Team: `security-ops`.
- Reply Rule: Thank the reporter, state that `security-ops` has been paged, and direct further details to the encrypted portal at `security.acme.example`.

## SOP-03: Refund & Billing Disputes (Code: REFUND-150 / INV-DISPUTE)
- Priority: Classify as `high` if the amount is over $500, otherwise `medium`.
- Policy: Support can auto-approve refunds up to $150 within 30 days of purchase. Anything over $150 or older than 30 days requires manager sign-off.
- Owner Team: `billing-ops`.
- Reply Rule: State the exact policy threshold ($150 / 30 days) when applicable and ask for the Invoice ID if missing.

## SOP-04: Enterprise Feature Requests & Roadmap Inquiries (Code: PROD-REQ)
- Priority: Classify as `low` (or `medium` if renewal is explicitly mentioned).
- Policy: Log the request in the product tracker; do NOT commit to shipping dates or confirm unannounced roadmap items.
- Owner Team: `product-mgmt`.
- Reply Rule: Thank the customer, confirm the feedback is logged with Product, and avoid making timeline promises.

## SOP-05: Account Access, SSO & Password Resets (Code: SSO-403)
- Priority: Classify as `medium` (or `high` if an entire organization is locked out).
- Policy: Never reset passwords or disable MFA over email without verifying the user's Org ID and admin email domain.
- Owner Team: `support-tier2`.
- Reply Rule: Request the Org ID and confirm the requester is a listed workspace admin before taking action.

## SOP-06: Sales Outreach & Cold Pitches (Code: SPAM-00)
- Priority: Always classify as `low`.
- Policy: Do not engage or book calls. Mark `requiresReply: false`.
- Owner Team: `none`.
- Reply Rule: Leave draft reply empty (`""`).
