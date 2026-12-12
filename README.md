# Ledger

The WebOS Ledger window displays private CodiCoin (CC) statements and offers Treasury
operations to the configured operator. The browser uses the existing signed
WebOS gateway. The Treasury and all credit mutations live in the Ledger
platform service.

Assemble with the parent viewer's `--ledger enabled` flag. The backend serves
the signed Ledger resource when configured with `WEBOS_LEDGER=1` and an
explicitly initialized private ledger.

When the service offers wallet transfers, choose **Review payment** to see the recipient, principal, Treasury fee, funding source and full debit. **Confirm payment** submits the quoted terms. If the confirmation is interrupted, refresh the statement or reopen Ledger to retrieve the signed receipt. Only an opaque request reference is stored on the device. The sender, recipient and Treasury can reopen or export their own statement entries with the accepted fee.

## Organization wallets

Open **Organization wallets** to see the wallets available to your account. To fund an organization, choose **Pay an organization from my wallet**. Search by name, partial reference or the full `party:` reference. For a wallet outside your list, enter the reference the recipient supplied. Review the recipient, regular CC amount, purpose, fee and total debit before confirming.

An appointed payer can open **Pay from organization wallet**. The transfer mandate must cover both the principal and fee. A bookkeeper can read statements. If a reply is interrupted, reopen **Organization wallets** to check for a receipt. For an unposted request, select **Resume payment** and reuse the same wallet and terms.

The mounted window exposes one read-only command through the WebOS command registry. `find-organizations` takes a single `query` string of 1–120 characters containing a name or reference. It returns `total` and up to five `wallets` with `name` and `reference`. Empty or malformed requests fail validation. The signed account must still own the open window. Payment and Treasury confirmations remain interactive.

## Treasury operator

Use **Review grant** to verify the recipient, regular wallet and Treasury debit. To return a settled service charge, choose **Review reversal** on its statement row. You can also enter the exact reference in **Review charge reversal**. Load older transactions to check historical charge details. Before confirmation, **Edit** restores the draft and **Cancel** clears it. If confirmation is interrupted, check the statement or retry the same request reference.

## Local workflow checks

The December 12, 2026 Chromium rehearsal passed 63 checks at each combination of 390 × 724 and 1280 × 840 with Intel UHD Graphics 620 and SwiftShader. Software rendering supported these workflows. The phone layout used touch emulation.

The test mounts Ledger and the WebOS command registry in an isolated browser. Personal transfers, grants and reversals use a disposable SQLite Ledger and the actual Python gateway with synthetic identity and session callbacks. Organization wallets use the Python request validator and an in-memory simulation of PostgreSQL permissions, balances, mandates and receipts. Production sign-in, desktop launch, PostgreSQL behavior and physical phone input require separate verification.

Run from a WebOS checkout with the Ledger service source, runtime, Playwright for Python and Chromium available. Store screenshots and reports outside the checkout.

```sh
export PYTHONPATH="$PWD/platform/ledger/src"
registry="$PWD/platform/runtime/active-system/assets/desktop/command-registry.mjs"
evidence="$(mktemp -d)"
python3 apps/ledger/tests/ledger_workflows.py "$registry" "$evidence" --renderer soft
python3 apps/ledger/tests/ledger_workflows.py "$registry" "$evidence" --renderer gpu --adapter Intel
```

Use the expected adapter name for your machine. Add `--package /path/to/unpacked/viewer` to check the package against its manifest and exercise its Ledger files.
