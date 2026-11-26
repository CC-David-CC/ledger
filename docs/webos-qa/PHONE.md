# Ledger device qualification

Ledger source `3f3d326e4edc` ran in WebOS viewer `8d95a743e8ae`. The viewer packages `app.mjs` as `index.mjs` and copies `style.css` with `--ledger enabled`. The signed development installation used synthetic accounts and its own initialized ledger.

Open **Apps → System Tools → Ledger** after signing in. Read the available balance, pending holds and account timing. Scroll to **Transactions**, use **Refresh statement**, and tap **Export CSV**. In the fixture, a 10,000 CC signup grant and a 1 CC image request on hold leave 9,999 CC available. The CSV reports the grant as posted and the hold with zero posted change.

| Workflow | Galaxy S10+ | Desktop Chromium |
| --- | --- | --- |
| Open and read available balance and holds | Pass | Pass |
| Read paid-through timing and estimate | Pass | Pass |
| Read and refresh transaction history | Pass | Pass |
| Download and verify statement CSV | Pass | Pass |
| Keep statements separate and display the exact Treasury supply for its operator | Pass | Pass |
| Grant 37 CC to another disposable account | Open | Pass |
| Reverse a synthetic 2 CC settled charge and confirm the recipient statement | Open | Pass |
| Page older transactions through the UI | Open | Open |

Five of eight workflows passed on the physical S10+ with Chrome 158.0.8127.92 at 411 CSS pixels. Seven of eight passed at 1300 CSS pixels in desktop Chromium 158.0.8127.36. Chromium at 820 CSS pixels also passed the statement and CSV checks. The two narrow windows showed all statement fields without horizontal scrolling, and wide desktop kept its table. Chromium exposed the table, column headers, and cells to accessibility tools on both layouts.

Account-to-account transfers remain in the isolated pilot. The screenshots show the test installation's schedule. Live scheduled renewals and cleanup remain paused. Hosted Chromium enforced sign-in, and all six changed hosted assets matched the built release. The immediate viewer rollback for this change is `/var/backups/webos-ledger-compact-statements-8d95a743e8ae/deploy-viewer.py rollback` on box-webhost.

![Ledger balance, pending hold and account timing on the Galaxy S10+](ledger-s10-statement.png)

![Ledger transaction cards and the Export CSV button on the Galaxy S10+](ledger-s10-transactions.png)
