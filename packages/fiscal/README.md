# @servision/fiscal

Offline parts of the Kosovo fiscal module: till keys and signing,
ATK `PosCoupon` / `CitizenCoupon` protobuf encoding, hash-chained journal, offline queue, daily
receipt numbering, coupon draft, receipt layout, cancel/return, receipt journal entry. No network calls.

**Status:** the totals, receipt model, cancel/return builders and journal entry below are built and tested. Returns are tracked per line by the `itemIndex` ledger described under "Cancel and return" (decided). The station does not use any of it yet.

## Protocol summary (from ATK's `pos-golang`)

1. `buildPosCoupon(draft, ctx)` builds the `PosCoupon`; `buildCitizenCoupon` (or `citizenCouponFrom`)
   builds the matching summary.
2. Serialise to protobuf, Base64 it (standard alphabet, padded).
3. Sign the SHA-256 of that Base64 **text** with ECDSA P-256, DER encoded, then Base64 the signature.
   `signCoupon(bytes, privateKey)` does steps 2 and 3; `signBase64Text` in `src/keys.ts` is the only
   place the text is hashed, once.
4. Submit: `POST /pos/coupon` with `{ "details": <b64 PosCoupon>, "signature": <b64 sig> }` (`submitBody`).
5. QR: `Base64(CitizenCoupon) + "|" + Base64(signature)` (`qrPayload`, `parseQrPayload`).

Cancel and Return need `referenceNo` (the `CouponId` being corrected); a Sale must not carry one.
Payments must add up to the total exactly. `assertPosCouponConsistent` checks: item totals ==
payments == `Total`; per tax group `TotalForTax + TotalTax` == the group's gross; `TotalNoTax == Total - TotalTax`.

## Units (PROVISIONAL, open question Q7)

As in upstream `model_builder.go`: `CouponItem.Price` is in e4 (EUR 0.0001, 15000 = EUR 1.50); every other
money field is in cents (Price 15000 x quantity 3 gives item `Total` 450). The upstream README contradicts
itself, so this stays provisional until settled on ATK TEST. `TaxRate` is the VAT letter. `TotalForTax` is
the group's net amount and `TotalTax` its VAT (upstream example: D 296 + 24 = 320).

**VAT rounding.** Upstream's `GetPosCoupon` example has four items (15000 x 3 = 450 C, 30000 x 2 = 600 E,
8000 x 4 = 320 D, 15000 x 3 = 450 E) and payments 500 + 1000 + 320. Rounding VAT per item, half away from
zero, then summing per group reproduces every upstream number exactly: C 450/0, D 296/24, E 889/161
(600 x 18/118 = 91.53 -> 92, 450 x 18/118 = 68.64 -> 69), Total 1820, TotalTax 185, TotalNoTax 1635. Rounding
once per group (the `@servision/domain` default) gives E 890/160, so ATK coupon building defaults to
`perLine` (`buildCouponDraft(lines, vatRounding = "perLine")`; `packages/domain` is unchanged).
Whether ATK's server also accepts per-group totals is still Q7. `src/atk-coupon.test.ts` asserts all the
upstream numbers with `perLine` and pins the `perGroup` result.

Other provisional choices: `CouponItem.Unit` is "cope" and `CouponItem.Type` is "TT" for every item. Both are
copied from upstream's `model_builder.go`, which does the same and does not explain them (add to the open
questions: what units and item types ATK accepts). `Time` is Unix seconds from the injected clock, and
Cancel/Return totals are positive.

## One source of totals

`computeFiscalTotals(lines, vatRounding)` in `src/totals.ts` is the only place fiscal totals are computed, in
cents: each line's `quantity x unitPriceE4` is rounded to the cent (the line is the unit of rounding), VAT is
per line by default, and groups, `Total`, `TotalTax` and `TotalNoTax` follow. `CouponDraft.totals` holds the
result and `buildPosCoupon` recomputes it from the draft's lines (a forged `draft.totals` is ignored), so draft,
coupon, QR and printed receipt agree. The old e4-level totals are gone: they gave VAT 1.60 where the coupon says
1.61, and 3 x 3333 e4 as 0.9999 where the coupon says 1.00 (one line of 3) or 0.99 (three lines of 1).
`CouponContext.vatRounding` is removed; the mode lives on the draft.

## Receipt model

`buildReceipt(posCoupon, venue, { copy, offline, receiptNo, verificationNo, qrPayload })` returns
`{ paperMm: 80, columns: 48, lines }`, printer-independent typed lines (`logo`, `text` with align and style,
`columns` label/value, `rule`, `blank`, `qr`). Every text line and label/value pair fits in 48 columns (long text is
wrapped at spaces, an over-long value is cut with an ellipsis). Content: RKS logo, big OFFLINE when queued, venue
name, NUI, VAT number, address, ATK unit; "e-kupon"; a heading and the original coupon number for Cancel and
Return; "KOPJE E KUPONIT" on copies (top and bottom); receipt number, coupon id, date-time in Europe/Belgrade,
SEF ID `branch-NUI-pos`, operator name and id (`operatorName` option); for a cancel the mandatory reason
(`reason` option, also allowed on a return); items as `qty x price (4 decimals)`, line total and VAT letter; total and
payments; per-letter VAT (rate, base, VAT), total without VAT, total VAT; the QR and the NUIKF. It throws if
`verificationNo` is not the coupon's or the QR is not the matching CitizenCoupon. Labels are Albanian and
plain Unicode; the renderer chooses the code page and draws the logo and QR. The RKS logo bitmap and the exact
label wording are not settled (to confirm with ATK's receipt sample).

## Cancel and return

`buildCancel(original, { ...ctx, reason }, { earlierCorrections, vatRounding? })` and
`buildReturn(original, [{ itemIndex, quantity }], ctx, { earlierCorrections })` take the original
`PosCoupon` (decode the journal's `couponB64` with `decodeJournalCoupon`) and set `Type` and `ReferenceNo`.
Only a Sale can be corrected; a correction needs its own CouponId and the same business. Totals are positive.

**Which corrections count.** `earlierCorrections` is the complete list of corrections already issued against
the sale: `{ type: "cancel" }` or `{ type: "return", lines }` (the `ReturnedAmount` lines of that return, from
`ReceiptJournalEntry.returned`). The station's own hash-chained journal is the authority on which exist; the
cloud copy is only a mirror. Every correction recorded in the journal counts, whatever its ATK status (`queued`,
`sent` or `rejected`), because the money was paid out when it was issued. A rejected correction stays in the
list; it is to be fixed and resubmitted, never silently dropped. Before feeding a stored return entry back, check
it with `verifyReturnEntry(entry, original, earlierCorrections)` (see below).

**Rules between corrections** (`src/reversal.test.ts`, `src/reversal.property.test.ts`):

- A return after a cancel is refused, and so is a second cancel.
- A cancel after a partial return is allowed and refunds only what remains (the units no return took, with
  the money and VAT worked out as `planReturn` does). It needs `payments`, as a return does.
- A cancel after everything was returned is refused (nothing left to cancel).
- So cancel 200 c followed by a full return of 200 c cannot refund 400 c on a 200 c sale.

- **Cancel** needs a non-empty `reason` (spec 25.11). On an untouched sale it covers the whole sale and throws
  unless it reproduces the original's total and tax groups (another `vatRounding` would not); payments default
  to the original's. After returns it covers what is left (see above). The reason is not in ATK's `PosCoupon`:
  pass it to `buildReceipt` and `createReceiptJournalEntry`.
- **Return** needs `payments`, and only the original's items at the original price and letter. It returns
  `{ coupon, lines }`: `lines` are `{ itemIndex, quantity, totalMinor, vatMinor }` per sale line, named by position
  in the original (never matched by name: a sale may hold identical lines). Keep them with the receipt
  (`ReceiptJournalEntry.returned`) and pass the lines of all earlier returns of that sale in `earlierCorrections`.
  `planReturn(original, returned, earlierCorrections)` computes the refund without building the coupon, so the
  station can show the amount before choosing payments. The returns' lines are validated against the
  original first (valid positions, whole non-negative numbers, per line units, gross and VAT within the sale line
  and consistent with each other). Units and money are capped per sale line.
  - **Gross:** a partial return refunds quantity x price rounded to the cent, but at most what is left of the
    line's total; the return that completes the sold quantity refunds exactly what is left, as the line's `Total`
    (so it is not Price x Quantity). 2 x 12.50 e4 = 25 c: returns of 1 and 1 refund 13 c and 12 c.
  - **VAT:** a return refunds the VAT of the line's cumulative refund after it minus before it
    (`vatFromGross`), so the parts add up to the sale line's VAT exactly at full return and never exceed it
    (2 x 1.02 E collects 31 c: returns refund 16 c and 15 c). The original must carry per-line VAT (the default);
    a per-group original is refused.
  - **Units under a cent:** 3 x 50 e4 = 2 c refunds 1 c, 1 c, 0 c. The 0 c unit is a legal line, but a coupon needs
    money to pay out, so it can only be returned together with a line that refunds money (open: a 0 c unit
    left alone cannot be returned).
  Tax groups are computed from the line totals and VATs, so groups, `Total` and payments agree on every return.
  `src/reversal.property.test.ts` checks the invariants (cumulative gross and VAT per line and per sale never
  exceed the sale, equal it at full return) over 300 random sales with identical lines and random return sequences,
  plus random cancel-after-return and return-after-cancel cases.

## Receipt journal entry

`createReceiptJournalEntry(signed, { receiptNo, qrPayload, status, offline, failureReason? })` builds the entry
the station appends to the `Journal` as its payload text: `couponB64` and `signatureB64` exactly as submitted,
the NUIKF, receipt number, QR payload, `status` `queued | sent | rejected`, `offline`, and copies of the coupon's
id, type, `referenceNo` and issue time (`issuedAtMs`, which starts the offline queue's 48 h). `serializeReceiptJournalEntry`
writes JSON with a fixed key order; `parseReceiptJournalEntry` rejects unknown fields, bad enums or Base64, and any
copy that disagrees with the stored coupon or QR. For a cancel the `reason` is carried too (required); for a return `returned` (the `ReturnResult.lines`) is
required, one line per coupon item, and is checked against the coupon's items, quantities, totals and VAT. Parsing accepts any Base64 signature, so before
resending a stored entry the station must verify it: `verifyReceiptJournalEntry(entry, publicKey)` checks the
signature over the coupon's Base64 text and the QR's signature, and `parseReceiptJournalEntry(payload, publicKey)`
throws if either fails. Journal entries are append-only: a status change is a new entry.

**Status.** `queued`: not yet accepted by ATK (issued offline, or a network/transport failure; it is retried).
`sent`: ATK accepted it. `rejected`: ATK refused the coupon; only then is `failureReason` allowed. A rejected
correction still counts against the sale; it is to be fixed and resubmitted, not dropped.

**Checking a return against its sale.** Parsing cannot see the sale, so a `returned` line saying `itemIndex` 0 for
what was really Wine would be accepted and let Wine be refunded twice.
`verifyReturnEntry(entry, original, earlierCorrections)` throws unless every returned `itemIndex` exists in the
sale, the coupon item behind it has that sale line's name, unit price and VAT letter, the quantities do not
exceed what was sold minus the earlier returns, and the money is what `planReturn` gives.

## Signature encoding: DER

`SIGNATURE_ENCODING` is `"der"`. Upstream `signer.go` (commit e28cc25d32f315674c72ed5710cb2fba274f2714)
uses Go's `ecdsa.SignASN1`, which returns ASN.1 DER, and Base64-encodes it. Not yet confirmed on ATK TEST.

## Licence of the vendored schema

`proto/models.proto` is copied from https://github.com/fiskalizimi/pos-golang (commit
`e28cc25d32f315674c72ed5710cb2fba274f2714`, file `/models.proto`), MIT, Copyright (c) 2024 fiskalizimi.
The full licence text and copyright notice are in the header of that file; keep them when you edit it.
The generated `src/gen/` is derived from it.

## Regenerating the protobuf code

`src/gen/models_pb.js` and `.d.ts` are checked in, so tests need no codegen. To regenerate after changing
the `.proto`:

    npm run codegen -w @servision/fiscal

This runs `buf generate` (`buf.yaml`, `buf.gen.yaml`) with `@bufbuild/protoc-gen-es`, target `js+dts`.
The `ts` target is not used because it emits TypeScript `enum`s, which `erasableSyntaxOnly` forbids.

## Verification status

The encoding is checked by a protobuf byte string derived by hand in `src/atk-coupon.test.ts` (independent of
the library), round trips, and sign/verify tests. It has **not** been cross-checked against the Go reference:
that needs running external code (`pos-golang`, plus a Go container), which is pending the user's approval.
Until then, byte-for-byte agreement with ATK and Go verifying our signature are unproven.

## Tests

    npm test -w @servision/fiscal
