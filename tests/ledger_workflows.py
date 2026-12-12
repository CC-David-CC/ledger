"""Offline Ledger rehearsal. Real WebOS Ledger UI, command registry and request validator.
Isolated Python memory models the role and balance rules in 057_party_wallets.psql.
All browser requests are intercepted. No persistence beyond each simulation.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from urllib.parse import urlsplit
from uuid import UUID

from playwright.sync_api import expect, sync_playwright
from webos_ledger import SUPPLY, Ledger, LedgerError
from webos_ledger.gateway import LedgerGateway
from webos_ledger.ledger import TRANSFER_FEE
from webos_ledger.party_wallets import PartyWalletError, validate


def uid(i):
    return str(UUID(int=i))


ME = "user:" + uid(3)
PAYEE = "user:" + uid(4)
SOURCE, BOOKS, DEST = map(uid, (11, 12, 13))
LABELS = {
    SOURCE: "Town repair fund",
    BOOKS: "Bookkeeper only",
    DEST: "Example Co",
    **{uid(i): "Company " + str(i) for i in range(20, 27)},
}
FEE = int(TRANSFER_FEE)
assert FEE == 10000


class Model:
    def __init__(self):
        self.calls = []
        self.entries = {}
        self.receipts = {}
        self.funds = {ME: 60000, "party:" + SOURCE: 30000, PAYEE: 0, "party:" + DEST: 0, "Treasury": 0}
        self.mandate = uid(40)
        self.spent = 0
        self.limit = 15000
        self.interrupt = None
        self.transfers = True
        self.can_pay = True
        self.visible = LABELS.copy()

    def request(self, op, args):
        self.calls.append([op, args])
        try:
            return {"result": self.dispatch(op, args)}
        except PartyWalletError as error:
            return {"failure": str(error), "status": error.status}

    def dispatch(self, op, a):
        assert a["resource"] == "ledger"
        if op.startswith("party-"):
            validate(dict(operation=op, **a))
        b = a.get("business")
        wallet = ME if b is None else "party:" + b
        able = b == SOURCE and self.can_pay
        if op == "party-wallets":
            return {
                "transfers": self.transfers,
                "wallets": [{"business": k, "name": v} for k, v in self.visible.items()],
            }
        if op in ("statement", "party-statement"):
            funds = str(self.funds.get(wallet, 0))
            st = {
                "available": funds,
                "held": "0",
                "trial": "0",
                "transferable": funds,
                "entries": self.entries.get(wallet, []),
                "nextBefore": None,
            }
            if self.transfers:
                st.update(transferFee=str(FEE))
            if b is None:
                return dict(st, organizationWallets=True)
            if b not in self.visible:
                raise PartyWalletError(403, "You have no appointment to read this wallet.")
            m = {
                "id": self.mandate,
                "name": "Alex",
                "person": ME,
                "starts": "2026-01-01T00:00:00Z",
                "expires": "2030-01-01",
                "active": True,
                "authorizedBy": "Town Council",
                "debited": str(self.spent),
                "limit": str(self.limit),
            }
            return dict(
                st,
                business=b,
                owner=LABELS[b],
                wallet=wallet,
                signer=ME,
                signedByName="Alex",
                canPay=able,
                isOwner=False,
                payers=[],
                mandates=[m] if able and self.mandate else [],
            )
        if op == "party-recipient":
            lookup = a["lookup"]
            if a["kind"] == "organization" and lookup in LABELS:
                return {"subject": "party:" + lookup, "name": LABELS[lookup]}
            if a["kind"] == "person" and lookup == "payee":
                return {"subject": PAYEE, "name": "payee"}
            raise PartyWalletError(422, "No active wallet matches that recipient.")
        if op == "party-payment-receipt":
            return self.receipts.get(a["reference"], {"status": "unposted"})
        if op in ("party-quote", "party-pay"):
            ref = a.get("reference")
            if ref in self.receipts:
                old = self.receipts[ref]
                if (wallet, a["target"], a["amount"], a["fee"], a["mandate"], a["purpose"]) != tuple(
                    old[k] for k in ["sender", "recipient", "amount", "fee", "mandate", "purpose"]
                ):
                    raise PartyWalletError(409, "This reference belongs to a different payment.")
                return old
            if not self.transfers:
                raise PartyWalletError(403, "Wallet transfers are unavailable.")
            if b and not able:
                raise PartyWalletError(403, "A whole-organization payer appointment is required.")
            if b and not self.mandate:
                raise PartyWalletError(403, "An active transfer mandate is required.")
            target = a["target"]
            if target == wallet:
                raise PartyWalletError(
                    422, "Choose another wallet, a positive whole amount and a payment purpose."
                )
            if not b and not target.startswith("party:"):
                raise PartyWalletError(422, "Choose an organization wallet for this payment.")
            amount = int(a["amount"])
            total = FEE + amount
            reason = None
            available = self.funds[wallet]
            if total > available:
                reason = "Insufficient available regular CC for the principal and fee."
            if b and self.spent + total > self.limit:
                reason = "The principal and fee exceed the remaining transfer mandate."
            quote = {
                "sender": wallet,
                "recipient": target,
                "signer": ME,
                "signedByName": "Alex",
                "senderName": LABELS[b] if b else "Alex",
                "recipientName": "payee" if target == PAYEE else LABELS[target[6:]],
                "purpose": a["purpose"],
                "amount": str(amount),
                "fee": str(FEE),
                "totalDebit": str(total),
                "available": str(available),
                "mandate": self.mandate if b else None,
                "mandateAvailable": str(self.limit - self.spent) if b else None,
                "reason": reason,
            }
            if op == "party-quote":
                return quote
            if a["mandate"] != quote["mandate"] or a["fee"] != quote["fee"]:
                raise PartyWalletError(409, "The fee or mandate changed. Review the payment again.")
            if reason:
                raise PartyWalletError(409, reason)
            stop = self.interrupt
            self.interrupt = None
            if stop == "before":
                raise PartyWalletError(503, "Lost connection.")
            self.funds[wallet] -= total
            self.funds[target] = self.funds.get(target, 0) + amount
            self.funds["Treasury"] += FEE
            if b:
                self.spent += total
            assert sum(self.funds.values()) == 90000
            posted = dict(quote, status="posted", reference=ref, authorizedBy=ME)
            self.receipts[ref] = posted
            for account, delta in ((wallet, -total), (target, amount)):
                self.entries.setdefault(account, []).insert(
                    0,
                    dict(
                        posted,
                        kind="transfer",
                        createdAt=1797105600,
                        delta=str(delta),
                        description="Wallet transfer",
                    ),
                )
            if stop == "after":
                raise PartyWalletError(503, "Lost connection.")
            return posted
        raise AssertionError(op)


mount = """async subject=>{
  const session={public:{sub:subject,sid:'fixture-session',kind:'registered',name:'Alex'}};
  window.account=subject;
  const files={request:async(op,args)=>{
      const r=await modelRequest(op,args);
      if('failure' in r)throw Object.assign(Error(r.failure),{status:r.status});
      return r.result;
  }};
  const {createCommandRegistry}=await import('/command-registry.mjs');
  const registry=createCommandRegistry({currentSubject:()=>window.account,currentSession:()=>session});
  const host={storage:{signedInSubject:()=>window.account,accountFileContext:async()=>({files,owner:subject,valid:()=>window.account===subject})},
     commands:subject && registry.scope({windowId:'1',appId:'ledger',owner:subject,isOpen:()=>true})};
  window.registry=registry;
  const {mount}=await import('/index.mjs');
  window.view=mount(host);
  document.body.append(view.element);
  window.end=()=>{view.dispose();view.element.remove()};
}"""


def case(browser, opts, width):
    renderer = opts.renderer
    mobile = width < 700
    out = opts.evidence / f"ledger-{width}-{renderer}"
    out.mkdir(parents=True, exist_ok=True)
    p = browser.new_page(
        viewport={"width": width, "height": 724 if mobile else 840},
        is_mobile=mobile,
        has_touch=mobile,
        service_workers="block",
    )
    p.set_default_timeout(6000)
    model = Model()
    report = {
        "build": "package" if opts.package else "source",
        "width": width,
        "browser": browser.version,
        "errors": [],
        "blocked": [],
        "defects": [],
        "passes": [],
        "sha256": {},
    }
    files = {}
    source = Path(__file__).resolve().parents[1]
    if opts.package:
        registry = json.loads((opts.package / "assets/desktop/apps.json").read_text())
        ledger = next(app for app in registry["apps"] if app["id"] == "ledger")
        folder = (opts.package / Path(ledger["path"]).parent).resolve()
        assert folder.is_relative_to(opts.package.resolve())
    for name in ("index.mjs", "organizations.mjs", "style.css"):
        if opts.package:
            data = (folder / name).read_bytes()
            assert hashlib.sha256(data).hexdigest() == ledger["files"][name]["sha256"]
        else:
            data = (source / ("app.mjs" if name == "index.mjs" else name)).read_bytes()
        files[name] = data
    files["command-registry.mjs"] = opts.registry.read_bytes()
    report["sha256"] = {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}

    def route(event):
        url = urlsplit(event.request.url)
        name = url.path[1:]
        if url.netloc != "isolated.invalid" or (name and name not in files):
            report["blocked"].append(name)
            return event.abort()
        if not name:
            return event.fulfill(
                content_type="text/html",
                body='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}.window-content{display:block;height:calc(100dvh - 48px);overflow:auto;box-sizing:border-box}</style>',
            )
        return event.fulfill(
            content_type="text/css" if name.endswith(".css") else "text/javascript", body=files[name]
        )

    p.context.route("**/*", route)
    p.on("requestfailed", lambda req: report["errors"].append(req.failure))
    p.on("pageerror", lambda error: report["errors"].append(str(error)))
    p.on("console", lambda e: report["errors"].append(e.text) if e.type == "error" else None)
    dispatch = model.request
    p.expose_function("modelRequest", lambda op, args: dispatch(op, args))
    p.goto("https://isolated.invalid/")
    p.evaluate(
        """()=>{const gl=document.createElement('canvas').getContext('webgl2');window.glRenderer=gl?.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)}"""
    )
    report["renderer"] = p.evaluate("glRenderer")
    print(out, report["renderer"])
    adapter = report["renderer"]
    if renderer == "gpu":
        assert (
            adapter
            and opts.adapter.lower() in adapter.lower()
            and not any(x in adapter.lower() for x in ("swiftshader", "llvmpipe", "lavapipe", "software"))
        ), adapter
    else:
        assert adapter and "SwiftShader" in adapter, adapter

    def ready():
        p.locator("main:not([aria-busy])").wait_for(state="visible")

    def start():
        p.evaluate(mount, ME)
        ready()

    def btn(s):
        return p.get_by_role("button", name=s, exact=True)

    def label(s):
        return p.get_by_label(s, exact=True).filter(visible=True)

    def click(s):
        item = btn(s)
        item.tap() if mobile else item.click()
        ready()

    def check(cond, s):
        report["passes" if cond else "defects"].append(s)
        if not cond:
            print("FAILED", s)

    def cmd(a):
        return p.evaluate(
            """async args=>{try{return await registry.execute({windowId:'1',command:'find-organizations',args})}catch(e){return {error:e.message}}}""",
            a,
        )

    def shot(name):
        p.screenshot(path=out / (name + ".png"))

    def overflow():
        return p.locator(".window-content").evaluate("el=>el.scrollWidth-el.clientWidth")

    try:
        p.evaluate(mount, None)
        ready()
        check(
            "Sign in again" in p.locator("main").inner_text()
            and not model.calls
            and not p.evaluate("registry.list().length"),
            "A guest cannot reach Ledger data or commands",
        )
        p.evaluate("end()")
        start()
        check(
            p.evaluate("registry.list().map(row=>row.id)") == ["find-organizations"],
            "Only the read-only organization search is exposed",
        )
        click("Organization wallets")
        click("Pay an organization from my wallet")
        search = label("Find an organization in my wallets")
        ref = label("Recipient organization reference")
        amt = label("Principal in regular CC")
        purpose = label("Shared payment purpose")
        prefix = "webos:party-payment:" + ME + ":"
        target = "party:" + DEST
        for q in ["Example", "Company", target]:
            result = cmd({"query": q})
            search.fill(q)
            choices = p.locator(".wallet-choices button").all_text_contents()
            check(
                result.get("total") == (7 if q == "Company" else 1)
                and choices == [w["name"] + " · " + w["reference"][-8:] for w in result["wallets"]],
                f"Human and agent search by {q}",
            )
        check(
            all(
                "error" in cmd(a)
                for a in [{"query": " "}, {"query": "a" * 121}, {"query": "Example", "pay": True}]
            ),
            "Invalid command inputs rejected",
        )
        search.fill("Example")
        click("Example Co · " + DEST[-8:])
        assert ref.input_value() == target
        search.fill("unknown")
        assert ref.input_value() == ""
        search.fill("Example")
        click("Example Co · " + DEST[-8:])
        amt.fill("0")
        purpose.fill("Repairs")
        click("Review wallet payment")
        check(not btn("Confirm wallet payment").count() and not model.receipts, "Zero principal rejected")
        amt.fill("42")
        click("Review wallet payment")
        check(overflow() == 0, "No quote overflow")
        check(
            p.locator("main").evaluate("m=>m.getRootNode().activeElement?.innerText")
            in ["Edit wallet payment", "Confirm wallet payment"],
            "Focus moves to review action",
        )
        shot("quote")
        click("Edit wallet payment")
        assert not model.receipts
        check(btn("Cancel wallet payment").count() == 1, "Explicit cancel on draft")
        p.evaluate('([k])=>localStorage.setItem(k,"1")', [prefix + uid(444)])
        click("Organization wallets")
        click("Open Bookkeeper only")
        check(not btn("Pay from organization wallet").count(), "Read-only role has no pay button")
        check(not btn("Resume payment " + uid(444)).count(), "Read-only role has no resume button")
        shot("readonly")
        p.evaluate("localStorage.clear()")
        click("Organization wallets")
        click("Open Town repair fund")
        click("Pay from organization wallet")
        person = label("Recipient username")
        person.fill("bad!")
        amt.fill("5")
        purpose.fill("Repairs")
        click("Review wallet payment")
        status = p.locator("main > p[role=status]")
        check(
            "registered username" in status.inner_text() and not btn("Confirm wallet payment").count(),
            "Reject malformed recipient via Python validator",
        )
        expect(status).to_be_in_viewport()
        person.fill("payee")
        amt.fill("5001")
        click("Review wallet payment")
        check(btn("Confirm wallet payment").is_disabled(), "Mandate counts fee and blocks excess payment")
        shot("blocked")
        click("Edit wallet payment")
        amt.fill("5000")
        click("Review wallet payment")
        check(
            overflow() == 0 and btn("Confirm wallet payment").is_enabled(),
            "Allowed exact remaining mandate",
        )
        click("Cancel wallet payment")
        check(
            not model.receipts and btn("Pay from organization wallet").is_visible(),
            "Cancel sends no payment and restores payer action",
        )
        click("Pay from organization wallet")
        person.fill("payee")
        amt.fill("5000")
        purpose.fill("Repairs")
        click("Review wallet payment")
        model.can_pay = False
        click("Confirm wallet payment")
        check(
            not model.receipts
            and "appointment" in status.inner_text()
            and not p.evaluate("localStorage.length"),
            "Revoked appointment at confirmation refused and cleaned up",
        )
        model.can_pay = True
        click("Refresh statement")
        click("Pay from organization wallet")
        person.fill("payee")
        amt.fill("5000")
        purpose.fill("Repairs")
        click("Review wallet payment")
        model.interrupt = "after"
        click("Confirm wallet payment")
        check(
            "interrupted" in status.inner_text() and len(model.receipts) == 1,
            "Disconnect after acceptance leaves one receipt",
        )
        payment_id = next(iter(model.receipts))
        check(
            p.evaluate("Object.entries(localStorage)") == [[prefix + payment_id, "1"]],
            "Browser stores only opaque reference",
        )
        p.evaluate("end()")
        start()
        click("Organization wallets")
        check(
            payment_id in p.locator("main").inner_text() and p.evaluate("localStorage.length") == 0,
            "Reopen restores accepted payment exactly once",
        )
        click("Open Town repair fund")
        check(
            "Repairs" in p.locator("tbody").first.inner_text()
            and model.funds["party:" + SOURCE] == 15000
            and model.spent == 15000,
            "Mandate, balance and receipt persisted",
        )
        check(
            model.funds[PAYEE] == 5000 and model.funds["Treasury"] == 10000,
            "Payer to person credited and fee conserved",
        )
        click("Organization wallets")
        click("Pay an organization from my wallet")

        def fill():
            search.fill(target)
            click("Example Co · " + DEST[-8:])
            amt.fill("42")
            purpose.fill("Books")
            click("Review wallet payment")

        fill()
        model.interrupt = "before"
        click("Confirm wallet payment")
        check(
            "interrupted" in status.inner_text() and len(model.receipts) == 1,
            "Disconnect before approval has no debit",
        )
        retry = model.calls[-1][1]["reference"]
        p.evaluate("end()")
        start()
        click("Organization wallets")
        click("Resume payment " + retry)
        click("My regular wallet")
        fill()
        click("Confirm wallet payment")
        check(
            "Payment posted." in status.inner_text()
            and retry in status.inner_text()
            and len(model.receipts) == 2,
            "Successful retry uses original reference",
        )
        check(
            model.funds[ME] == 49958
            and model.funds["party:" + DEST] == 42
            and model.funds["Treasury"] == 20000
            and model.spent == 15000,
            "Personal to organization amount, fee and balances agree",
        )
        check(p.evaluate("localStorage.length") == 0, "All pending references cleared")
        check(len([op for op, a in model.calls if op == "party-pay"]) == 4, "One post per explicit confirm")
        click("Organization wallets")
        click("Open Example Co")
        check(retry in p.locator("tbody").first.inner_text(), "Receipt visible on receiving statement")
        check(overflow() == 0, "No horizontal statement overflow")
        shot("credited")
        model.visible.pop(DEST)
        check(
            cmd({"query": "Example"}) == {"total": 0, "wallets": []},
            "Command uses current role assignments",
        )
        model.transfers = False
        p.evaluate("([k])=>localStorage.setItem(k,'1')", [prefix + uid(123)])
        click("Organization wallets")
        check(
            not btn("Resume payment " + uid(123)).count()
            and not btn("Pay an organization from my wallet").count(),
            "No resume or payment if the gateway disables transfers",
        )
        click("Open Town repair fund")
        check(
            not btn("Pay from organization wallet").count()
            and not btn("Resume payment " + uid(123)).count(),
            "Payer statement honors disabled transfers",
        )
        p.evaluate("localStorage.clear()")
        p.evaluate("window.account='other'")
        check("error" in cmd({"query": "Example"}), "Command inaccessible after changing accounts")
        p.evaluate("id=>window.account=id", ME)
        p.evaluate("end()")
        check(
            "error" in cmd({"query": "Example"}) and not p.evaluate("registry.list().length"),
            "Command inaccessible after close",
        )

        active = {ME, PAYEE}
        treasury_calls = []
        report["sqlite_ops"] = treasury_calls
        with TemporaryDirectory(prefix="ledger-", dir=out) as tmp:
            database = Path(tmp) / "ledger"
            service = Ledger(database, create=True)
            service.initialize(ME)
            service.grant(ME, "seed", PAYEE, 80)
            service.reserve("charge:1", PAYEE, 7, "Synthetic workspace renewal")
            service.settle("charge:1", PAYEE)
            service.grant(ME, "seed:2", ME, 20000)
            gateway = LedgerGateway(
                service,
                active.__contains__,
                lambda sub, sid: sub in active and sid == "fixture-session",
                find_recipient={"payee": PAYEE, "alex": ME}.get,
                transfers=True,
            )
            actor = SimpleNamespace(kind="registered", sub=ME, sid="fixture-session")
            lose_response = None

            def sqlite_request(op, args):
                nonlocal lose_response
                assert args["resource"] == "ledger"
                treasury_calls.append([op, args])
                try:
                    receipt = gateway.dispatch(actor, dict(operation=op, **args))
                    if op == lose_response:
                        lose_response = None
                        return {"status": 503, "failure": "Confirmation interrupted"}
                    return {"result": receipt}
                except LedgerError as error:
                    return {"status": 403, "failure": str(error)}

            dispatch = sqlite_request

            def balance():
                return int(service.statement(PAYEE)["balance"])

            def writes():
                return [(op, row) for op, row in treasury_calls if op in ["grant", "reverse", "transfer"]]

            actor.sub = PAYEE
            p.evaluate(mount, PAYEE)
            ready()
            check(btn("CodiCoin Treasury").count() == 0, "Non-operator cannot see Treasury")
            check(
                all(
                    "failure" in sqlite_request(op, dict(resource="ledger", **fields))
                    for op, fields in [
                        ("grant", {"target": ME, "amount": "1", "reference": "role-denied"}),
                        ("reverse", {"reference": "charge:1"}),
                        ("statement", {"treasury": True}),
                    ]
                ),
                "SQLite LedgerGateway refuses non-operator grant, reversal and Treasury statement",
            )
            assert balance() == 73
            p.evaluate("end()")
            actor.sub = ME
            start()
            click("CodiCoin Treasury")
            name = label("Recipient username")
            value = label("Amount (CC)")
            reference = label("Settled charge reference")
            status = p.locator("main > p[role=status]")
            before = len(writes())
            name.fill("missing")
            value.fill("37")
            click("Review grant")
            check(
                "No active account" in status.inner_text() and not btn("Confirm grant").count(),
                "Unknown grant user fails before review",
            )
            name.fill("payee")
            value.fill("0")
            click("Review grant")
            check(not btn("Confirm grant").count() and len(writes()) == before, "Zero grant blocked")
            value.fill("37")
            value.press("Enter")
            ready()
            check(
                len(writes()) == before and btn("Confirm grant").is_visible() and balance() == 73,
                "Enter only opens Treasury grant review",
            )
            panel = p.locator(".treasury-review")
            check(
                "37 CC" in panel.inner_text() and PAYEE in panel.inner_text() and overflow() == 0,
                "Grant review shows subject and exact amount without overflow",
            )
            check(
                btn("Edit grant").evaluate("b=>b.getRootNode().activeElement===b"),
                "Keyboard focus on Edit instead of Confirm",
            )
            shot("grant")
            click("Edit grant")
            check(
                name.input_value() == "payee" and value.input_value() == "37", "Grant edit restores fields"
            )
            click("Review grant")
            click("Cancel grant")
            check(
                not name.input_value() and not value.input_value() and len(writes()) == before,
                "Grant cancel clears the draft without posting",
            )
            name.fill("payee")
            value.fill("37")
            click("Review grant")
            click("Refresh statement")
            check(
                not btn("Confirm grant").count() and len(writes()) == before,
                "Refresh drops grant confirmation",
            )
            click("Review grant")
            active.remove(PAYEE)
            click("Confirm grant")
            check(
                "unavailable" in status.inner_text() and balance() == 73,
                "Real service rejects inactive grant recipient at confirmation",
            )
            active.add(PAYEE)
            click("Edit grant")
            click("Review grant")
            lose_response = "grant"
            click("Confirm grant")
            check(
                "interrupted" in status.inner_text() and balance() == 110,
                "Lost grant response leaves one settled credit",
            )
            grant_ref = writes()[-1][1]["reference"]
            check(
                btn("Cancel grant").is_disabled() and btn("Edit grant").is_disabled(),
                "No false cancellation after lost confirmation",
            )
            click("Retry grant")
            check(
                writes()[-1][1]["reference"] == grant_ref
                and balance() == 110
                and grant_ref in status.inner_text(),
                "Same grant retry has one debit and a visible receipt",
            )
            before = len(writes())
            reference.fill("   ")
            click("Review charge reversal")
            check(
                "settled charge reference" in status.inner_text() and len(writes()) == before,
                "Empty reversal reference rejected",
            )
            reference.fill("grant:seed")
            click("Review charge reversal")
            check(
                "Choose a settled charge" in status.inner_text() and len(writes()) == before,
                "Unrelated Treasury entry rejected",
            )
            click("Review reversal for charge:1")
            check(
                "7 CC" in panel.inner_text()
                and "Synthetic workspace renewal" in panel.inner_text()
                and "charge:1" in panel.inner_text()
                and overflow() == 0,
                "Statement reversal shows exact charge and total without overflow",
            )
            shot("reverse")
            click("Edit charge reversal")
            check(reference.input_value() == "charge:1", "Reversal edit restores charge reference")
            reference.press("Enter")
            ready()
            click("Cancel charge reversal")
            check(
                not reference.input_value() and balance() == 110 and len(writes()) == before,
                "Reversal review, Enter, edit and cancel do not post",
            )
            click("Review reversal for charge:1")
            click("Confirm charge reversal")
            check(
                balance() == 117
                and len(writes()) == before + 1
                and "Charge reversed." in status.inner_text(),
                "Explicit reversal returns 7 CC to original wallet",
            )
            check(btn("Review reversal for charge:1").count() == 0, "No duplicate reversal shortcut")
            reference.fill("charge:1")
            click("Review charge reversal")
            check(
                "already been reversed" in status.inner_text() and len(writes()) == before + 1,
                "Repeated reversal blocked",
            )
            p.evaluate("end()")
            service = Ledger(database)
            gateway.ledger = service
            start()
            click("CodiCoin Treasury")
            history = p.locator("tbody").first.inner_text()
            check(
                grant_ref in history and "reversal:charge:1" in history,
                "Receipts persist across service and UI reopen",
            )
            check(overflow() == 0, "No horizontal Treasury statement overflow")
            shot("treasury")
            click("My CodiCoin")
            name.fill("payee")
            payment = label("Recipient receives (CC)")
            payment.fill("10001")
            click("Review payment")
            check(
                btn("Confirm payment").is_disabled(),
                "Personal wallet refuses fee beyond available regular balance",
            )
            click("Edit payment")
            payment.fill("12")
            click("Review payment")
            lose_response = "transfer"
            click("Confirm payment")
            click("Refresh statement")
            check(
                "Payment confirmed." in p.locator("main").inner_text()
                and p.evaluate("localStorage.length") == 0
                and balance() == 129,
                "SQLite personal transfer recovers after lost response",
            )
            report["sqlite_balance"] = {
                "payee": balance(),
                "treasury": int(service.statement(ME, treasury=True)["balance"]),
                "operator": int(service.statement(ME)["balance"]),
            }
            check(
                sum(report["sqlite_balance"].values()) == SUPPLY,
                "SQLite Treasury, personal wallets and fee reconcile to exact supply",
            )
            check(
                not name.input_value() and not payment.input_value(),
                "Posted payment never leaves an unchanged paid draft after receipt recovery",
            )
            shot("personal-recovered")
            p.evaluate("end()")
        check(not database.exists(), "Private SQLite fixture cleaned up")
    finally:
        report["calls"] = model.calls
        report["balances"] = model.funds
        report["receipts"] = list(model.receipts)
        if report["errors"] or report["defects"] or report["blocked"]:
            shot("failure")
        (out / "report.json").write_text(json.dumps(report, indent=2))
        p.context.close()
        print("Result", len(report["passes"]), report["defects"], report["errors"])
    assert not (report["defects"] or report["blocked"] or report["errors"]), report["defects"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("registry", type=Path, help="Local WebOS command-registry.mjs")
    parser.add_argument("evidence", type=Path, help="Private output directory outside all repositories")
    parser.add_argument("--renderer", choices=["gpu", "soft"], required=True)
    parser.add_argument("--adapter", help="Expected hardware adapter name fragment, required for GPU")
    parser.add_argument("--package", type=Path, help="Optional unpacked WebOS viewer root")
    parser.add_argument("--widths", type=int, nargs="+", default=[390, 1280])
    opts = parser.parse_args()
    if not __debug__ or (opts.renderer == "gpu" and not opts.adapter):
        parser.error("Use Python assertions and supply --adapter for GPU runs.")
    os.umask(0o077)
    mode = opts.renderer
    with sync_playwright() as pw:
        args = (
            ["--enable-gpu", "--ignore-gpu-blocklist", "--use-gl=angle", "--use-angle=gl"]
            if mode == "gpu"
            else ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
        )
        browser = pw.chromium.launch(
            channel="chromium",
            headless=True,
            args=args + ["--disable-background-networking", "--disable-component-update"],
        )
        try:
            for width in opts.widths:
                case(browser, opts, width)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
