# Ledger

The WebOS Ledger window displays private CodiCoin (CC) statements and offers Treasury
operations to the configured operator. The browser uses the existing signed
WebOS gateway. The Treasury and all credit mutations live in the Ledger
platform service.

Assemble with the parent viewer's `--ledger enabled` flag. The backend serves
the signed Ledger resource when configured with `WEBOS_LEDGER=1` and an
explicitly initialized private ledger.
