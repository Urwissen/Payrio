# Fiscal compliance in Germany

This document explains how Payrio meets the Kassensicherungsverordnung (KassenSichV), the GoBD and the DSFinV-K, and what an operator has to do before going live.

## TSE transactions

Every order is recorded as a transaction in a technical security device (TSE):

| Event | TSE call | Process type |
| --- | --- | --- |
| First item added to an order | `startTransaction` | `Kassenbeleg-V1` |
| Items sent to the kitchen or bar | start + finish | `Bestellung-V1` (order lines) |
| Order paid | `finishTransaction` with `Beleg` | `Kassenbeleg-V1` |
| Order cancelled | `finishTransaction` with `AVBelegabbruch` | `Kassenbeleg-V1` |
| Refund | own transaction with `Beleg` and negative amounts | `Kassenbeleg-V1` |
| Training register | no TSE, receipts marked as training | - |

The process data follows the DSFinV-K format, e.g. `Beleg^12.50_0.00_0.00_0.00_0.00^12.50:Bar` (gross amounts per VAT rate, then payments).

Each register needs its own TSE client id (`tse_client_id`, default: the register serial number).

## Receipts

Printed and digital receipts contain the data required by § 6 KassenSichV: company name and address, date and time of start and end, receipt number, items with quantities and prices, VAT amounts per rate, payments, the TSE serial number, transaction number, signature counter, signature and the register serial number. The QR code uses the official `V0;…` format so it can be checked with the tax authority app.

Interim bills are printed as "Zwischenrechnung - kein Kassenbeleg". Reprints of paid orders are marked "KOPIE".

## TSE failure

If the TSE cannot be reached, sales continue. The failure is stored in `fiscal_transactions.error`, the back office shows the number of failed transactions, and the receipt prints "TSE ausgefallen". Long outages must be documented by the operator.

## Providers

### Software TSE (default)

`apps/server/src/fiscal/software-tse.ts` signs with ECDSA P-256 keys stored in the database. It behaves like a real TSE (transaction numbers, signature counter, signatures, export) so the full flow can be developed, demonstrated and trained.

**It is not certified by the BSI and must not be used for real sales in Germany.**

### fiskaly SIGN DE (production)

`apps/server/src/fiscal/fiskaly.ts` connects to the certified cloud TSE of fiskaly (API v2). To switch:

1. Create a TSS and an API key in the fiskaly dashboard.
2. In Payrio open **Setup → Fiscal**, choose *fiskaly SIGN DE* and enter API key, API secret and TSS id.
3. Create one fiskaly client per register in the fiskaly dashboard (or API) and enter its id as **TSE client ID** on the register under **Setup → Registers & terminals**.

The TAR export of a cloud TSE is downloaded from the provider dashboard.

## Business day closing (Z report)

**POS → More → Close register** counts the cash drawer (by denomination), calculates the expected cash from opening float, cash sales, refunds and cash movements, and stores the closing with the difference. Closings are numbered per register and cannot be changed.

## DSFinV-K export

**Setup → Fiscal → Download DSFinV-K (ZIP)** exports all closings of a period with the files of the DSFinV-K (cash point closing, transactions, lines, VAT, payments, TSE data, master data such as locations, registers and TSE devices) plus `index.xml` and the DTD, ready for the tax auditor's IDEA import.

## Checklist before going live

- [ ] Configure fiskaly (or another certified TSE) instead of the software TSE.
- [ ] Enter company name, address, tax number and VAT id under **Settings**.
- [ ] Give every register a unique serial number.
- [ ] Report registers and TSE to the tax office (Mitteilungspflicht nach § 146a Abs. 4 AO) via ELSTER once the electronic reporting is available for your case.
- [ ] Keep procedural documentation (Verfahrensdokumentation) for the installation.
- [ ] Set `PAYRIO_JWT_SECRET` and back up the SQLite database regularly. Retention period for fiscal data is 10 years.
