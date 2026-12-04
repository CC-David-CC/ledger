# Ledger

The WebOS Ledger window displays private CodiCoin (CC) statements and offers Treasury
operations to the configured operator. The browser uses the existing signed
WebOS gateway. The Treasury and all credit mutations live in the Ledger
platform service.

Assemble with the parent viewer's `--ledger enabled` flag. The backend serves
the signed Ledger resource when configured with `WEBOS_LEDGER=1` and an
explicitly initialized private ledger.

When the service offers wallet transfers, choose **Review payment** to see the recipient, principal, Treasury fee, funding source and full debit. **Confirm payment** submits the quoted terms. If the confirmation is interrupted, refresh the statement or reopen Ledger to retrieve the signed receipt. Only an opaque request reference is stored on the device. The sender, recipient and Treasury can reopen or export their own statement entries with the accepted fee.
