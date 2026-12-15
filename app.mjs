import {organizationWallets} from './organizations.mjs';

const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
const credits = value => number.format(BigInt(value));
const price = value => credits(value) + ' CC';
const time = value => date.format(new Date(value * 1000));

const statusLabels = {held: 'On hold', posted: 'Posted', released: 'Released'};
const periodTypes = {'welcome-credit':'Signup grant','sponsored-refill':'Sponsored refill','renewal':'Account renewal',
  'metered-work':'Metered work','hold-placed':'Hold placed','hold-released':'Hold released','hold-settled':'Hold settled',
  'transfer-principal':'Transfer principal','transfer-fee':'Ledger sending fee','renewal-protection':'Renewal protection set',
  'renewal-protection-used':'Renewal protection used','mail-charge':'Mail charge','service-charge':'Service charge',
  issue:'Treasury issuance',grant:'Regular grant',reversal:'Reversal',retire:'Account retirement'};
const mailResults = {'local-delivery':'Accepted by local mailbox','inbound-accepted':'Outside mail accepted',
  'relay-accepted':'Accepted by paid relay','relay-rejected':'Rejected by paid relay',
  'relay-attempted':'Attempted through paid relay','rejected-before-relay':'Stopped before reaching paid relay',
  'recipient-server-accepted':'Accepted by recipient mail server',
  bounce:'Bounced after paid relay acceptance'};

function csvText(value) {
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001F]*[=+@-]|^[\t\r\n]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function mount(host) {
  const doc = host.document ?? document;
  const element = doc.createElement('section');
  element.className = 'window-content';
  const root = element.attachShadow({mode: 'open'});
  const subject = host.storage.signedInSubject();
  let closed = false;
  let treasury = false;
  let business = null;
  let busy = false;
  let statement;
  let grantAttempt;
  const create = (tag, text) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  function coinName(before = '', after = '') {
    const label = doc.createDocumentFragment();
    const brand = create('span');
    brand.className = 'coin-name';
    brand.append(create('strong', 'C'), 'odi', create('strong', 'C'), 'oin');
    label.append(before, brand, after);
    return label;
  }
  const style = create('link');
  style.rel = 'stylesheet';
  style.href = new URL('./style.css', import.meta.url);
  const main = create('main');
  const status = create('p', 'Loading your statement…');
  status.setAttribute('role', 'status');
  const nav = create('nav');
  nav.setAttribute('aria-label', 'CodiCoin accounts');
  const content = create('div');
  main.append(nav, status, content);
  root.append(style, main);

  function valid() {
    return !closed && subject && host.storage.signedInSubject() === subject;
  }

  async function request(operation, fields = {}) {
    const context = await host.storage.accountFileContext();
    if (!valid() || !context.valid()) throw Error('Sign in again to use Ledger.');
    const result = await context.files.request(operation, {resource: 'ledger', ...fields});
    if (!valid() || !context.valid()) throw Error('Sign in again to use Ledger.');
    return result;
  }

  async function run(work) {
    if (closed || busy) return;
    busy = true;
    main.setAttribute('aria-busy', 'true');
    status.textContent = '';
    try {
      await work();
    } catch (error) {
      if (!closed) {
        status.textContent = error.message || 'Ledger could not complete the request.';
        status.scrollIntoView({block: 'nearest'});
      }
    } finally {
      busy = false;
      main.removeAttribute('aria-busy');
    }
  }

  function button(label, action) {
    const item = create('button', label);
    item.type = 'button';
    item.addEventListener('click', () => void run(action));
    return item;
  }

  function field(label, input) {
    const node = create('label', label);
    node.append(input);
    return node;
  }

  const summary = create('dl');
  summary.className = 'balances';
  const history = create('section');
  history.className = 'history';
  const columns = ['Date', 'Activity', 'Amount (CC)', 'Status', 'Reference'];
  const rows = create('tbody');
  rows.setAttribute('role', 'rowgroup');
  function statementPage(fields) {
    return business ? request('party-statement', {business, ...fields}) : request('statement', {treasury, ...fields});
  }
  const older = button('Older transactions', async () => {
    const page = await statementPage({before: statement.nextBefore});
    if (treasury) statement.entries.push(...page.entries);
    appendRows(page.entries);
    statement.nextBefore = page.nextBefore;
    older.hidden = statement.nextBefore === null;
  });

  const tableWrapper = create('div');
  tableWrapper.className = 'table-wrapper';
  tableWrapper.tabIndex = 0;
  const table = create('table');
  table.setAttribute('role', 'table');
  table.setAttribute('aria-label', 'Transactions');
  const head = create('thead');
  head.setAttribute('role', 'rowgroup');
  const headings = create('tr');
  headings.setAttribute('role', 'row');
  for (const label of columns) {
    const heading = create('th', label);
    heading.scope = 'col';
    heading.setAttribute('role', 'columnheader');
    headings.append(heading);
  }
  head.append(headings);
  table.append(head, rows);
  tableWrapper.append(table);
  const empty = create('p', 'No transactions yet.');
  const download = button('Export CSV', async () => {
    let before = null;
    const lines = ['Created,Activity,Amount (CC),Posted change (CC),Status,Reference,Related reference,Transfer fee (CC),Total debit (CC),Sender,Recipient,Funding wallet,Destination bucket,Authorized by,Purpose,Service payer,Sponsorship,Mail delivery,Mail outcome'];
    do {
      const page = await statementPage({before, limit: 200});
      for (const entry of page.entries) {
        lines.push([
          csvText(new Date(entry.createdAt * 1000).toISOString()), csvText(entry.description),
          entry.amount, entry.delta, csvText(statusLabels[entry.status] ?? entry.status),
          csvText(entry.reference), csvText(entry.related), entry.fee ?? '', entry.totalDebit ?? '',
          csvText(entry.sender), csvText(entry.recipient ?? entry.beneficiary),
          csvText(entry.source ?? entry.funding ?? (entry.mailFunding && Object.entries(entry.mailFunding)
            .map(([wallet,amount]) => amount + ' ' + wallet + ' CC').join(' / '))),
          csvText(entry.bucket), csvText(entry.authorizedBy), csvText(entry.purpose),
          csvText(entry.servicePayer), csvText(entry.sponsorship),
          csvText(entry.mailJob), csvText(mailResults[entry.mailRelayResult ?? entry.mailOutcome]),
        ].join(','));
      }
      before = page.nextBefore;
    } while (before !== null);
    const url = URL.createObjectURL(new Blob([lines.join('\r\n') + '\r\n'], {type: 'text/csv;charset=utf-8'}));
    const link = create('a');
    link.href = url;
    link.download = business ? 'webos-wallet-'+business+'.csv' : treasury ? 'webos-treasury.csv' : 'webos-ledger.csv';
    root.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

  });
  const historyHeader = create('header');
  historyHeader.className = 'history-header';
  const period = create('section');
  period.className = 'history ledger-period';
  period.hidden = true;
  const reconcile = button('Reconcile period', openPeriod);
  reconcile.hidden = true;
  historyHeader.append(create('h2', 'Transactions'), reconcile, download);
  history.append(historyHeader, empty, tableWrapper, older);

  function statementTable(caption, columns) {
    const frame = create('div'), table = create('table'), head = create('thead'), labels = create('tr'), body = create('tbody');
    frame.className = 'table-wrapper';
    frame.tabIndex = 0;
    table.className = 'period-table';
    table.setAttribute('role', 'table');
    table.setAttribute('aria-label', caption);
    head.setAttribute('role', 'rowgroup');
    labels.setAttribute('role', 'row');
    body.setAttribute('role', 'rowgroup');
    for (const name of columns) {
      const th = create('th', name);
      th.scope = 'col';
      th.setAttribute('role', 'columnheader');
      labels.append(th);
    }
    head.append(labels);
    table.append(head, body);
    frame.append(table);
    return {frame, append(values) {
      const row = create('tr');
      row.setAttribute('role', 'row');
      values.forEach((value, index) => {
        const cell = create('td'), label = create('span', columns[index]);
        label.className = 'compact-label';
        label.setAttribute('aria-hidden', 'true');
        cell.setAttribute('role', 'cell');
        cell.append(label, value);
        row.append(cell);
      });
      body.append(row);
    }};
  }

  function openPeriod() {
    const first = create('input'), last = create('input'), form = create('form'), output = create('div');
    const utc = epoch => new Date(epoch * 1000).toISOString();
    const now = Math.floor(Date.now() / 1000);
    first.type = last.type = 'date';
    first.required = last.required = true;
    first.value = utc(now - 30 * 86400).slice(0,10);
    last.value = utc(now).slice(0,10);
    const submit = create('button', 'Show balances and activity');
    submit.type = 'submit';
    form.append(field('First day (UTC)', first), field('Last day (UTC)', last), submit);
    const scope = {business, treasury};
    const close = button('Close period', () => { period.hidden = true; history.hidden = false; });
    period.replaceChildren(create('h2', 'Reconcile period'), close, form, output);
    period.hidden = false;
    history.hidden = true;
    first.focus();

    form.addEventListener('submit', event => {
      event.preventDefault();
      void run(async () => {
        const from = Date.parse(first.value + 'T00:00:00Z') / 1000;
        const until = Date.parse(last.value + 'T00:00:00Z') / 1000 + 86400;
        if (!Number.isInteger(from) || !Number.isInteger(until) || until <= from) throw Error('Choose the first and last days in order.');
        const report = await request('period-statement', {...scope, from, until, after:null});
        showReport(report);
      });
    });

    function showReport(report) {
      const range = {from:report.from, until:report.until};
      const walletName = name => ({regular:'Regular CC',trial:'Trial CC',treasury:'Treasury'})[name] ?? name;
      const balanceTable = statementTable('Period balances', ['Wallet','Cutoff','Settled CC','Pending holds CC','Protected CC','Available CC']);
      const activity = statementTable('Period activity', ['Time (UTC)','Type','Wallet','Settled change','Hold change','Protected change','Reference']);
      const facts = [create('p','Opening before '+utc(report.from)+'. Closing before '+utc(report.until)+'.')];
      for (const wallet of report.balances) for (const stage of ['opening','closing']) {
        const value = wallet[stage];
        balanceTable.append([walletName(wallet.wallet),stage === 'opening' ? 'Opening' : 'Closing',
          credits(value.settled),credits(value.held),credits(value.protected),credits(value.available)]);
      }
      let after = report.next;
      function append(entries) {
        for (const row of entries) activity.append([utc(row.at),periodTypes[row.type] ?? row.type,walletName(row.wallet),
          credits(row.settled),credits(row.held),credits(row.protected),row.reference]);
      }
      append(report.entries);
      const more = button('More period activity', async () => {
        const page = await request('period-statement',{...scope,...range,after});
        append(page.entries);
        after = page.next;
        more.hidden = after === null;
      });
      more.hidden = after === null;
      const save = button('Export period CSV', async () => {
        const lines = ['Record,Time (UTC),Wallet,Type,Original operation kind,Settled CC,Held CC,Protected CC,Available CC,Reference'];
        for (const wallet of report.balances) for (const stage of ['opening','closing']) {
          const value = wallet[stage];
          lines.push([stage,csvText(utc(stage === 'opening' ? report.from : report.until)),csvText(wallet.wallet),'','',
            value.settled,value.held,value.protected,value.available,''].join(','));
        }
        let page = report;
        while (true) {
          for (const row of page.entries) lines.push(['activity',csvText(utc(row.at)),csvText(row.wallet),csvText(row.type),
            csvText(row.kind),row.settled,row.held,row.protected,'',csvText(row.reference)].join(','));
          if (page.next === null) break;
          page = await request('period-statement',{...scope,...range,after:page.next});
        }
        const url = URL.createObjectURL(new Blob([lines.join('\r\n')+'\r\n'],{type:'text/csv;charset=utf-8'}));
        const link = create('a');
        link.href = url;
        const owner = scope.business ?? (scope.treasury ? 'treasury' : 'personal');
        link.download = 'webos-'+owner+'-period-'+utc(report.from).slice(0,10)+'.csv';
        root.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url),1000);
      });
      output.replaceChildren(...facts, balanceTable.frame, save, create('h3','Period activity'),
        report.entries.length ? activity.frame : create('p','No activity in this period.'), more);
    }
  }

  function appendRows(entries) {
    for (const entry of entries) {
      const row = create('tr');
      row.setAttribute('role', 'row');
      const reference = create('span', entry.reference);
      if (entry.related) reference.append(create('small', 'Related: ' + entry.related));
      const change = entry.delta === '0' && entry.kind === 'hold' && !entry.sponsorship ? credits(entry.amount) : credits(entry.delta);
      const activity = create('span', entry.description);
      if (entry.kind === 'transfer' && entry.fee !== undefined) {
        activity.append(create('small', 'Recipient receives ' + price(entry.amount) + ' · Treasury fee ' + price(entry.fee)),
          create('small', 'Total debit ' + price(entry.totalDebit) + ' from regular CC'),
          create('small', 'From ' + entry.sender), create('small', 'To ' + entry.recipient));
      }
      if (entry.kind==='transfer' && entry.authorizedBy) {
        activity.append(create('small','Signed by '+(entry.signedByName??entry.authorizedBy)),create('small',entry.purpose));
        if (entry.mandate) activity.append(create('small','Mandate '+entry.mandate));
      }
      if (entry.beneficiary && entry.bucket === 'trial') {
        activity.append(create('small', 'Treasury to trial wallet · ' + entry.beneficiary),
          create('small', entry.purpose), create('small', 'Authorized by ' + entry.authorizedBy));
      }
      if (entry.sponsorship) {
        activity.append(create('small', 'Payer ' + entry.servicePayerName + ' · Beneficiary ' + entry.beneficiaryName),
          create('small', price(entry.amount) + ' · Regular wallet · Authorized by ' + (entry.signedByName ?? entry.authorizedBy)),
          create('small', 'Sponsorship ' + entry.sponsorship));
      }
      if (entry.mailJob) {
        activity.append(create('small', mailResults[entry.mailRelayResult ?? entry.mailOutcome] ?? 'Awaiting delivery evidence'),
          create('small', 'Mail delivery ' + entry.mailJob));
      }
      if (treasury && entry.kind === 'hold' && entry.status === 'posted' &&
          !statement.entries.some(item => item.kind === 'reversal' && item.related === entry.reference)) {
        const inspect = button('Review reversal', () => reviewReversal(entry.reference));
        inspect.setAttribute('aria-label', 'Review reversal for ' + entry.reference);
        activity.append(inspect);
      }
      const values = [time(entry.createdAt), activity, change,
        statusLabels[entry.status] ?? entry.status, reference];
      values.forEach((value, index) => {
        const cell = create('td');
        cell.setAttribute('role', 'cell');
        const label = create('span', columns[index]);
        label.className = 'compact-label';
        label.setAttribute('aria-hidden', 'true');
        cell.append(label, value);
        row.append(cell);
      });
      rows.append(row);
    }
  }

  const payments = create('section');
  const paymentTitle = create('h2', 'Pay another wallet');
  const paymentForm = create('form');
  const payee = create('input');
  payee.required = true;
  payee.maxLength = 64;
  const principal = create('input');
  principal.required = true;
  principal.inputMode = 'numeric';
  principal.pattern = '[1-9][0-9]{0,18}';
  const reviewButton = create('button', 'Review payment');
  paymentForm.append(field('Recipient username', payee), field('Recipient receives (CC)', principal), reviewButton);
  const review = create('section');
  const recovery = create('div');
  payments.append(paymentTitle, recovery, paymentForm, review);
  const pendingPrefix = 'webos:ledger:pending:' + subject + ':';
  const local = doc.defaultView.localStorage;
  let retryReference;
  let submittedPayment;

  function showPaymentForm(reference) {
    retryReference = reference;
    review.replaceChildren();
    paymentForm.hidden = false;
    payee.focus();
  }

  async function restorePayments() {
    recovery.replaceChildren();
    const refs = Object.keys(local).filter(key => key.startsWith(pendingPrefix));
    for (const key of refs) {
      const reference = key.slice(pendingPrefix.length);
      const receipt = await request('transfer-receipt', {reference});
      if (receipt.status === 'posted') {
        // A lost response can leave the paid draft in the form. Preserve any new edits.
        if (submittedPayment?.reference === reference) {
          if (payee.value.trim() === submittedPayment.username && principal.value === submittedPayment.amount) {
            paymentForm.reset();
          }
          submittedPayment = undefined;
        }
        recovery.append(create('p', 'Payment confirmed. Recipient received ' + price(receipt.amount)
          + ' and the Treasury fee was ' + price(receipt.fee) + '. Reference ' + receipt.reference));
        local.removeItem(key);
      } else if (receipt.status === 'unposted') {
        if (refs.length === 1) retryReference = reference;
        recovery.append(create('p', 'No receipt yet for payment ' + reference + '.'),
          button('Retry this payment', async () => {
            showPaymentForm(reference);
            status.textContent = 'Enter the same recipient and amount to review this payment again.';
          }));
      }
    }
  }

  paymentForm.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      const username = payee.value.trim();
      const amount = principal.value;
      const fee = statement.transferFee;
      const {subject: target} = await request('recipient', {username});
      if (target === subject) throw Error('Choose a different account.');
      const total = BigInt(amount) + BigInt(fee);
      const reference = retryReference ?? crypto.randomUUID();
      paymentForm.hidden = true;
      const details = create('dl');
      details.className = 'transfer-details';
      for (const [label, value] of [
        ['Acting for', subject], ['Charged to', 'My regular CC wallet'],
        ['Recipient', username + ' · ' + target], ['Recipient receives', price(amount)],
        ['WebOS Treasury fee', price(fee)], ['Total debit', price(total)],
      ]) details.append(create('dt', label), create('dd', value));
      const confirm = button('Confirm payment', async () => {
        // Store only the opaque reference on the device. The signed receipt owns the payment details.
        local.setItem(pendingPrefix + reference, '1');
        submittedPayment = {reference, username, amount};
        let result;
        try {
          result = await request('transfer', {reference, target, amount, fee});
        } catch {
          throw Error('Confirmation was interrupted. Refresh the statement to check this payment.');
        }
        if (result.status === 'declined') {
          const receipt = await request('transfer-receipt', {reference});
          if (receipt.status === 'posted') {
            await load(false);
            return;
          }
          local.removeItem(pendingPrefix + reference);
          submittedPayment = undefined;
          showPaymentForm();
          throw Error(result.message);
        }
        if (result.status !== 'posted') throw Error('Refresh the statement to check this payment.');
        paymentForm.reset();
        await load(false);
      });
      confirm.disabled = total > BigInt(statement.transferable);
      review.replaceChildren(create('h3', 'Review payment'), details);
      if (confirm.disabled) review.append(create('p', 'Available regular funds are '
        + price(statement.transferable) + '. This payment requires ' + price(total) + '.'));
      review.append(confirm, button('Edit payment', async () => showPaymentForm(reference)));
      (confirm.disabled ? review.lastChild : confirm).focus();
    });
  });

  const controls = create('section');
  const treasuryTitle = create('h2');
  treasuryTitle.append(coinName('', ' Treasury'));
  controls.append(treasuryTitle);
  const grant = create('form');
  const recipient = create('input');
  recipient.required = true;
  recipient.maxLength = 64;
  const amount = create('input');
  amount.required = true;
  amount.inputMode = 'numeric';
  amount.pattern = '[1-9][0-9]{0,18}';
  const grantTitle = create('h3', 'Regular wallet grant');
  const grantButton = create('button', 'Review grant');
  grant.append(field('Recipient username', recipient), field('Amount (CC)', amount), grantButton);
  const correction = create('form');
  const reference = create('input');
  reference.required = true;
  reference.maxLength = 180;
  correction.append(field('Settled charge reference', reference), create('button', 'Review charge reversal'));
  const treasuryReview = create('section');
  treasuryReview.className = 'treasury-review';

  function dismissTreasuryReview() {
    treasuryReview.replaceChildren();
    grantTitle.hidden = grant.hidden = correction.hidden = false;
  }

  function reviewTreasury(form, input, title, command, fields, items, warning = '') {
    const details = create('dl');
    details.className = 'transfer-details';
    for (const [label, value] of [['Authorized by', subject], ['Charged to', 'WebOS Treasury'], ...items]) {
      details.append(create('dt', label), create('dd', value));
    }
    const confirm = button('Confirm ' + title, async () => {
      let result;
      try {
        result = await request(command, fields);
        if (result.status !== 'posted') throw Error('Missing Treasury receipt.');
      } catch (error) {
        if (error.status >= 400 && error.status < 500) throw error;
        // An interrupted confirmation may have posted. Keep retries on the same reference.
        edit.disabled = cancel.disabled = true;
        confirm.textContent = 'Retry ' + title;
        throw Error('Confirmation was interrupted. Check the Treasury statement or retry the same reference.');
      }
      confirm.disabled = true;
      if (command === 'grant') grantAttempt = undefined;
      form.reset();
      dismissTreasuryReview();
      const receipt = (command === 'grant' ? 'Grant posted.' : 'Charge reversed.') + ' Reference ' + result.reference;
      try {
        await load(true);
        status.textContent = receipt;
        status.scrollIntoView({block: 'nearest'});
      } catch {
        throw Error(receipt + ' Refresh to update the Treasury statement.');
      }
    });
    const edit = button('Edit ' + title, () => {
      dismissTreasuryReview();
      input.focus();
    });
    const cancel = button('Cancel ' + title, () => {
      form.reset();
      dismissTreasuryReview();
      input.focus();
    });
    grantTitle.hidden = grant.hidden = correction.hidden = true;
    treasuryReview.replaceChildren(create('h3', 'Review ' + title), details);
    if (warning) treasuryReview.append(create('p', warning));
    treasuryReview.append(confirm, edit, cancel);
    edit.focus({preventScroll: true});
    treasuryReview.scrollIntoView({block: 'nearest'});
  }

  grant.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      const username = recipient.value.trim();
      const value = amount.value;
      if (BigInt(value) > BigInt(statement.available)) throw Error('Insufficient available Treasury credits.');
      const {subject: target} = await request('recipient', {username});
      if (username !== recipient.value.trim() || value !== amount.value) throw Error('The grant changed. Review it again.');
      if (!grantAttempt || grantAttempt.target !== target || grantAttempt.amount !== value) {
        grantAttempt = {target, amount: value, reference: 'owner-grant:' + crypto.randomUUID()};
      }
      reviewTreasury(grant, recipient, 'grant', 'grant', grantAttempt, [
        ['Recipient', username + ' · ' + target], ['Destination', 'Regular wallet'],
        ['Treasury debit', price(value)], ['Request reference', grantAttempt.reference],
      ]);
    });
  });

  function reviewReversal(value) {
    if (!/^[A-Za-z0-9:/._-]{1,180}$/.test(value)) throw Error('Enter the settled charge reference.');
    const charge = statement.entries.find(entry => entry.reference === value);
    if (!charge && statement.nextBefore === null) throw Error('Settled charge unavailable.');
    if (charge && (charge.kind !== 'hold' || charge.status !== 'posted')) throw Error('Choose a settled charge.');
    if (statement.entries.some(entry => entry.kind === 'reversal' && entry.related === value)) {
      throw Error('This charge has already been reversed.');
    }
    reference.value = value;
    const items = [['Settled charge', value], ['Destination', 'Original funding wallets']];
    if (charge) items.push(['Activity', charge.description], ['Charged on', time(charge.createdAt)],
      ['Treasury debit', price(charge.amount)]);
    reviewTreasury(correction, reference, 'charge reversal', 'reverse', {reference: value}, items,
      charge ? '' : 'This charge is outside the loaded statement. Check the reference before restoring the full charge.');
  }

  correction.addEventListener('submit', event => {
    event.preventDefault();
    void run(() => reviewReversal(reference.value.trim()));
  });
  const refills = create('section');
  const refillForm = create('form');
  const beneficiary = create('input');
  beneficiary.required = true; beneficiary.maxLength = 64;
  const refillAmount = amount.cloneNode();
  const purpose = create('input');
  purpose.required = true; purpose.maxLength = 160;
  refillForm.append(field('Beneficiary username', beneficiary), field('Trial credits (CC)', refillAmount),
    field('Refill purpose', purpose), create('button', 'Review refill'));
  const refillReview = create('div'), refillStatus = create('div');
  refills.append(create('h3', 'Sponsored refill'), refillStatus, refillForm, refillReview);
  const refillPrefix = 'webos:ledger:refill:' + subject + ':';
  let retryRefill;
  async function restoreRefills() {
    refillStatus.replaceChildren(); refillReview.replaceChildren(); refillForm.hidden = false;
    retryRefill = undefined;
    const pending = Object.keys(local).filter(k => k.startsWith(refillPrefix));
    for (const key of pending) {
      const reference = key.slice(refillPrefix.length);
      const receipt = await request('refill-receipt', {reference});
      if (receipt.status === 'posted') {
        refillStatus.append(create('p', 'Refill confirmed. ' + price(receipt.amount)
          + ' added to the trial wallet. Reference ' + receipt.reference));
        local.removeItem(key);
      } else {
        if (pending.length === 1) retryRefill = reference;
        refillStatus.append(create('p', 'Unposted refill ' + reference), button('Resume this refill', () => {
          retryRefill = reference; beneficiary.focus();
          status.textContent = 'Enter the beneficiary, amount and purpose to review the refill.';
        }));
      }
    }
  }
  refillForm.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      const username = beneficiary.value.trim();
      const {subject: target} = await request('recipient', {username});
      const reference = retryRefill ?? crypto.randomUUID();
      const value = refillAmount.value, reason = purpose.value.trim();
      if (!reason) throw Error('Enter the refill purpose.');
      const details = create('dl');
      details.className = 'transfer-details';
      for (const [label, text] of [
        ['Acting for', 'WebOS Treasury'], ['Charged to', 'WebOS Treasury'], ['Authorized by', subject],
        ['Beneficiary', username + ' · ' + target], ['Funding destination', 'Trial wallet for WebOS services and renewals'],
        ['Treasury debit', price(value)], ['Purpose', reason],
      ]) details.append(create('dt', label), create('dd', text));
      const confirm = button('Confirm sponsored refill', async () => {
        local.setItem(refillPrefix + reference, '1');
        retryRefill = reference;
        try {
          await request('refill', {reference, target, amount: value, purpose: reason});
        } catch (error) {
          if (error.status >= 400 && error.status < 500) throw error;
          throw Error('Confirmation was interrupted. Reopen the Treasury statement to check this refill.');
        }
        refillForm.reset(); await load(true);
      });
      confirm.disabled = BigInt(value) > BigInt(statement.available);
      refillReview.replaceChildren(create('h3', 'Review sponsored refill'), details, confirm,
        button('Edit refill', () => {refillReview.replaceChildren();refillForm.hidden = false;beneficiary.focus();}));
      if (confirm.disabled) refillReview.append(create('p', 'Insufficient available Treasury credits.'));
      refillForm.hidden = true;
    });
  });
  const offers = create('section');
  const published = create('p');
  const offerForm = create('form');
  const periods = create('input'), recoveryDays = create('input');
  for (const input of [periods, recoveryDays]) { input.type='number'; input.min='1'; input.step='1'; input.required=true; }
  periods.max='51'; recoveryDays.max='2147483647';
  const offerReview = create('div');
  offerForm.append(field('Guaranteed four-hour periods', periods), field('Recovery days', recoveryDays),
    create('button','Review signup terms'));
  offers.append(create('h3','Introductory account terms'), published, offerForm, offerReview);
  const trialGrant = value => typeof value === 'string' && /^[0-9]+$/.test(value) ? BigInt(value) : null;
  offerForm.addEventListener('submit', event => {
    event.preventDefault();
    const count = Number(periods.value), days = Number(recoveryDays.value);
    const current = statement.introOffer;
    const terms = {reference:crypto.randomUUID(), previous:current?.id ?? null, periods:count, recoveryDays:days};
    const details = create('div');
    details.setAttribute('role', 'status');
    if (current === null) {
      details.append(create('p', 'The first offer has no published trial grant to preview.'));
    } else {
      const welcome = trialGrant(current.welcome);
      const hasProposal = Object.hasOwn(current, 'nextWelcome');
      const proposed = trialGrant(hasProposal ? current.nextWelcome : current.welcome);
      const renewal = current.renewalPrice;
      if (welcome === null || proposed === null || !Number.isSafeInteger(renewal) || renewal <= 0) {
        offerReview.replaceChildren(create('p', 'Refresh the Treasury statement to check the signup grant and renewal price.'));
        return;
      }
      if (hasProposal) terms.expectedWelcome = current.nextWelcome;
      const renewals = count - 1;
      const reserve = BigInt(renewals) * BigInt(renewal);
      if (reserve > proposed) {
        offerReview.replaceChildren(create('p', 'The trial grant cannot cover that many renewals. Choose fewer periods.'));
        return;
      }
      details.append(create('p', welcome === proposed
        ? 'New accounts will receive ' + credits(proposed) + ' trial CC.'
        : 'The grant for new accounts will change from ' + credits(welcome) + ' to ' + credits(proposed) + ' trial CC.'));
      if (renewals) details.append(create('p', price(reserve) + ' reserved for ' + renewals
        + (renewals === 1 ? ' renewal' : ' renewals') + ' at ' + price(renewal) + ' each.'));
      details.append(create('p', price(proposed - reserve) + ' available for services.'));
    }
    details.append(create('p', count + ' guaranteed four-hour ' + (count === 1 ? 'period' : 'periods')
      + ' · ' + (days === 1 ? '24 hours' : days + ' days') + ' to recover. Existing accounts receive no additional credits.'));
    offerForm.hidden = true;
    offerReview.replaceChildren(details,
      button('Publish signup terms', async () => {
        await request('publish-intro-offer', terms); await load(true);
        status.textContent='Signup terms published.';
      }), button('Edit signup terms', () => {offerReview.replaceChildren();offerForm.hidden=false;periods.focus();}));
  });
  controls.append(grantTitle, grant, treasuryReview, refills, offers, correction);
  const bridge = create('p', 'Bitcoin deposits and withdrawals are disabled.');
  const organizations=organizationWallets({doc,subject,create,button,field,request,price,load,message:value=>{status.textContent=value;}});
  main.insertBefore(organizations.menu,content);
  content.append(summary, payments, organizations.controls, history, period, controls, bridge);
  content.hidden = true;

  const personalButton = button('', () => load(false));
  const treasuryButton = button('', () => load(true));
  personalButton.append(coinName('My '));
  treasuryButton.append(coinName('', ' Treasury'));
  const organizationButton=button('Organization wallets',openOrganizations);
  organizationButton.hidden=true;
  const refresh = button('Refresh statement', () => organizations.menu.hidden ? load(treasury,business) : openOrganizations());
  treasuryButton.hidden = true;
  nav.append(personalButton, organizationButton, treasuryButton, refresh);

  async function openOrganizations() {
    await organizations.home();
    content.hidden=true;
    organizationButton.setAttribute('aria-pressed','true');
    personalButton.setAttribute('aria-pressed','false');
    treasuryButton.setAttribute('aria-pressed','false');
  }

  async function load(nextTreasury, nextBusiness=null) {
    const result = nextBusiness ? await request('party-statement',{business:nextBusiness}) : await request('statement', {treasury: nextTreasury});
    business=nextBusiness;
    organizations.menu.hidden=organizations.controls.hidden=true;
    treasury = nextTreasury;
    statement = result;
    reconcile.hidden = !result.periodStatements;
    history.hidden = false;
    period.hidden = true;
    period.replaceChildren();
    if (!business) {
      treasuryButton.hidden = !result.treasuryAllowed;
      if (!treasury) organizationButton.hidden=!result.organizationWallets;
    }
    personalButton.setAttribute('aria-pressed', String(!treasury && !business));
    organizationButton.setAttribute('aria-pressed',String(Boolean(business)));
    treasuryButton.setAttribute('aria-pressed', String(treasury));
    summary.replaceChildren();
    if (business) {
      addValue('Wallet owner',result.owner);
      addValue('Wallet reference',result.wallet);
      addValue('Signed in as',result.signedByName??result.signer);
      await organizations.show(result);
    }
    addValue('Available balance', price(result.available));
    const intro=result.accountTiming?.introTerms;
    const protectedCC=BigInt(result.protectedForRenewal ?? '0');
    addValue('Pending holds', price(BigInt(result.held)-protectedCC));
    if (result.protectedForRenewal !== undefined) addValue('Protected for renewals', price(protectedCC),
      result.coveredRenewals+' covered four-hour renewals remaining.');
    if (!treasury) {
      addValue('Trial balance', price(result.trial));
      addValue('Available regular CC', price(result.transferable));
    }
    if (treasury) addValue('Total supply', price(result.totalSupply));
    const timing = result.accountTiming;
    if (!treasury && timing) {
      if (result.guaranteedUntil) addValue('Guaranteed through', time(result.guaranteedUntil));
      if (intro?.recoveryDeadline) {
        addValue('Recharge or export by', time(intro.recoveryDeadline));
        const due=timing.paidThrough, cost=BigInt(timing.renewalPrice);
        const trial=BigInt(result.available)-BigInt(result.transferable)+protectedCC;
        const fromTrial=trial<cost?trial:cost;
        const sponsor=result.renewalSponsor;
        const details=create('div');
        const renew=button('Renew my account', () => {
          const funding=sponsor ? 'Charged to '+sponsor.payer+' from their regular wallet.'
            : 'Charged to your own wallets. '+price(fromTrial)+' trial and '+price(cost-fromTrial)+' regular CC.';
          details.replaceChildren(create('p','Four more hours for '+subject+'. '+funding),
            button('Confirm '+price(cost)+' renewal', async () => {
              const receipt=await request('resume-account',{due,price:cost.toString(),
                ...(sponsor ? {sponsorship:sponsor.id} : {})});await load(false);
              status.textContent='Renewal posted. Reference '+receipt.reference;
            }));
        });
        renew.disabled=sponsor ? !sponsor.canCharge : BigInt(result.available)+protectedCC<cost;
        if (sponsor && !sponsor.canCharge) details.append(create('p','The selected sponsor cannot cover this renewal. Update the payer in Account Management.'));
        summary.lastChild.append(renew,details);
      }
      else if (intro?.recoveryDays) addValue('Recovery period',
        (intro.recoveryDays===1?'24 hours':intro.recoveryDays+' days')+' after an unfunded renewal');
      addValue('Paid through', timing.retained ? 'Kept across resets' : time(timing.paidThrough));
      if (timing.scheduleState === 'paused') addValue('Scheduled renewals and cleanup', 'Paused');
      if (timing.scheduleState === 'unavailable') addValue('Renewal and cleanup schedule', 'Unavailable');
      if (timing.estimatedPaidThrough !== undefined) {
        const estimate = timing.estimatedPaidThrough === null ? 'Beyond year 9999' : time(timing.estimatedPaidThrough);
        addValue('Estimated paid through', estimate, 'Assumes no new paid API usage.');
      }
      if (timing.nextCleanup !== null) addValue('Next cleanup check', time(timing.nextCleanup));
      if (timing.nextRenewal !== null) {
        addValue('Next renewal', time(timing.nextRenewal), 'Your next renewal costs ' + price(timing.renewalPrice) + '.');
      }
      if (result.renewalSponsor && !timing.retained) {
        addValue('Renewal sponsor', result.renewalSponsor.payer,
          result.renewalSponsor.canCharge ? '' : 'Sponsorship is paused. Review the payer in Account Management.');
      }
      if (!result.renewalSponsor && timing.nextRenewal != null && BigInt(result.available)+protectedCC < BigInt(timing.renewalPrice)) {
        status.textContent = 'Your available balance is below the renewal price.';
      }
    }
    rows.replaceChildren();
    appendRows(result.entries);
    empty.hidden = result.entries.length > 0;
    tableWrapper.hidden = result.entries.length === 0;
    older.hidden = result.nextBefore === null;
    if (treasury && grantAttempt && result.entries.some(entry => entry.reference === 'grant:' + grantAttempt.reference)) {
      grantAttempt = undefined;
      grant.reset();
    }
    dismissTreasuryReview();
    controls.hidden = !treasury;
    refills.hidden = !treasury || !result.sponsoredRefills;
    if (!refills.hidden) await restoreRefills();
    offers.hidden = !treasury || !Object.hasOwn(result,'introOffer');
    if (!offers.hidden) {
      const current=result.introOffer;
      const welcome = trialGrant(current?.welcome);
      published.textContent=current ? (welcome === null ? 'Current trial grant unavailable' : 'Current signup grant: ' + credits(welcome) + ' trial CC')
        +' · '+current.periods+' guaranteed four-hour '+(current.periods===1?'period':'periods')
        +' · '+(current.recoveryDays===1?'24 hours':current.recoveryDays+' days')+' to recover.'
        : 'Choose the guaranteed term and recovery period for new accounts.';
      periods.value=current?.periods ?? ''; recoveryDays.value=current?.recoveryDays ?? '';
      offerForm.hidden=false;offerReview.replaceChildren();
    }
    payments.hidden = Boolean(business) || treasury || result.transferFee === undefined;
    if (!payments.hidden) {
      review.replaceChildren();
      retryReference = undefined;
      paymentForm.hidden = false;
      await restorePayments();
    }
    content.hidden = false;
  }

  function addValue(label, value, detail) {
    const item = create('div');
    item.append(create('dt', label), create('dd', value));
    if (detail) item.append(create('small', detail));
    summary.append(item);
  }

  const unregister = (subject ? host.commands : null)?.register({
    id:'find-organizations', description:'Find up to five organization wallets accessible to this account. No payment is made.',
    parameters:{query:'Organization name or reference, 1 to 120 characters'}
  }, organizations.findOrganizations);
  void run(() => load(false));
  return {element, focus: () => personalButton.focus(), dispose() {
    closed = true;
    unregister?.();
    root.replaceChildren();
  }};
}
