# 0005. The fiscal module is a separate package

## Status

Accepted, 2026-10-31. Follows D13 (Servision certified as a fiscal software, revised 2026-10-30) and D18.

## Context

Servision plans to be certified by ATK (Kosovo's tax administration) as a fiscal software (SEF). The protocol is small. The certification work is not: a hash-chained journal, an audit log, an offline queue with a 48-hour deadline, daily numbering and the receipt layout (from ATK's fiscalisation documents).

Four facts shape the design:

- Each till has its own ECDSA P-256 key and certificate. The key must not leave the till.
- A waiter phone that issued receipts would need its own key and certificate.
- After certification, ATK must be told in advance of any change to how fiscal data is made, stored or sent (KP 7.4). UI changes do not count.
- ATK publishes reference code in Go, C# and PHP (`pos-golang`, `pos-csharp`, `pos-php`).

## Decision

We will keep all fiscal-critical code in one package, `packages/fiscal` (`@servision/fiscal`), written in TypeScript.

- **Only the station issues receipts (D18).** The package is used by the Electron station and nowhere else. Phones and the backend never import it. The backend only receives copies of receipts.
- **Small and isolated.** It depends on `@servision/domain` for money and VAT, and otherwise only on `node:crypto`. No network calls and no UI code inside the offline core.
- **Versioned on its own, with a changelog.** Each release is marked fiscal or non-fiscal. Before a fiscal release ships, we send ATK the notice (KP 7.4).
- **`pos-golang` is the test oracle.** ATK's Go reference runs in Docker. Our coupons and signatures are checked against it, and against ATK's TEST environment (B11).

Facts from slice 1:

- The signature is encoded as ASN.1 DER, because ATK's documentation says "ECDSA (ASN.1)". Confirm this against `pos-golang` before any coupon goes to ATK. Until then it is pending.
- The journal is append-only and hash-chained. Each entry stores the SHA-256 of the previous entry, and `verifyChain` reports the first broken index. The store sits behind an interface, in memory for now, so the station can put SQLite behind it.
- Truncating the end of the journal is not caught by `verifyChain` alone. The station must anchor the head hash outside the journal.
- Money units are provisional. ATK's README contradicts itself on cents versus €0.0001. Settle them on the TEST environment, not from the README.
- Protobuf encoding of `PosCoupon`, network calls and the CSR are not in slice 1.

## Consequences

- The code that decides whether Servision stays certified is small enough to review in full.
- A fiscal change needs a version bump, a changelog line, tests against the oracle, and notice to ATK. It cannot ride along with a UI release.
- The till key and journal stay on the station ([0003](0003-electron-station.md)). Signing in the cloud would need ATK's answer to Q1 first.
- If phones ever take payment, this ADR and D18 must change, and each phone would need its own key.
- Adding a platform or a major version might need re-certification (Q6, unanswered).
- Fiscal code must not import from the staff app or the backend. A review should reject that.

## Sources

- [doc 15, Tech stack options](../15-tech-stack-options.md): the fiscal module paragraph
