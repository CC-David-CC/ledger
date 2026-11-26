const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
const credits = value => number.format(BigInt(value));
const price = value => credits(value) + ' CC';
const time = value => date.format(new Date(value * 1000));

const statusLabels = {held: 'On hold', posted: 'Posted', released: 'Released'};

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
      if (!closed) status.textContent = error.message || 'Ledger could not complete the request.';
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
  const older = button('Older transactions', async () => {
    const page = await request('statement', {treasury, before: statement.nextBefore});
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
    const lines = ['Created,Activity,Amount (CC),Posted change (CC),Status,Reference,Related reference'];
    do {
      const page = await request('statement', {treasury, before, limit: 200});
      for (const entry of page.entries) {
        lines.push([
          csvText(new Date(entry.createdAt * 1000).toISOString()), csvText(entry.description),
          entry.amount, entry.delta, csvText(statusLabels[entry.status] ?? entry.status),
          csvText(entry.reference), csvText(entry.related),
        ].join(','));
      }
      before = page.nextBefore;
    } while (before !== null);
    const url = URL.createObjectURL(new Blob([lines.join('\r\n') + '\r\n'], {type: 'text/csv;charset=utf-8'}));
    const link = create('a');
    link.href = url;
    link.download = treasury ? 'webos-treasury.csv' : 'webos-ledger.csv';
    root.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

  });
  const historyHeader = create('header');
  historyHeader.className = 'history-header';
  historyHeader.append(create('h2', 'Transactions'), download);
  history.append(historyHeader, empty, tableWrapper, older);

  function appendRows(entries) {
    for (const entry of entries) {
      const row = create('tr');
      row.setAttribute('role', 'row');
      const reference = create('span', entry.reference);
      if (entry.related) reference.append(create('small', 'Related: ' + entry.related));
      const change = entry.delta === '0' && entry.kind === 'hold' ? credits(entry.amount) : credits(entry.delta);
      const values = [time(entry.createdAt), entry.description, change,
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
  const grantButton = create('button');
  grantButton.append(coinName('Send '));
  grant.append(field('Recipient username', recipient), field('Amount (CC)', amount), grantButton);
  grant.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      const username = recipient.value.trim();
      const value = amount.value;
      if (!grantAttempt || grantAttempt.username !== username || grantAttempt.amount !== value) {
        const {subject: target} = await request('recipient', {username});
        grantAttempt = {username, target, amount: value, reference: 'owner-grant:' + crypto.randomUUID()};
      }
      const {username: _, ...fields} = grantAttempt;
      await request('grant', fields);
      grantAttempt = undefined;
      grant.reset();
      await load(true);
      status.replaceChildren(coinName('', ' sent.'));
    });
  });
  const correction = create('form');
  const reference = create('input');
  reference.required = true;
  const reverse = create('button', 'Reverse charge');
  correction.append(field('Settled charge reference', reference), reverse);
  correction.addEventListener('submit', event => {
    event.preventDefault();
    void run(async () => {
      await request('reverse', {reference: reference.value.trim()});
      correction.reset();
      await load(true);
      status.textContent = 'Charge reversed.';
    });
  });
  controls.append(grant, correction);
  content.append(summary, history, controls);
  content.hidden = true;

  const personalButton = button('', () => load(false));
  const treasuryButton = button('', () => load(true));
  personalButton.append(coinName('My '));
  treasuryButton.append(coinName('', ' Treasury'));
  const refresh = button('Refresh statement', () => load(treasury));
  treasuryButton.hidden = true;
  nav.append(personalButton, treasuryButton, refresh);

  async function load(nextTreasury) {
    const result = await request('statement', {treasury: nextTreasury});
    treasury = nextTreasury;
    statement = result;
    treasuryButton.hidden = !result.treasuryAllowed;
    personalButton.setAttribute('aria-pressed', String(!treasury));
    treasuryButton.setAttribute('aria-pressed', String(treasury));
    summary.replaceChildren();
    addValue('Available balance', price(result.available));
    addValue('Pending holds', price(result.held));
    if (treasury) addValue('Total supply', price(result.totalSupply));
    const timing = result.accountTiming;
    if (!treasury && timing) {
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
      if (timing.nextRenewal != null && BigInt(result.available) < BigInt(timing.renewalPrice)) {
        status.textContent = 'Your available balance is below the renewal price.';
      }
    }
    rows.replaceChildren();
    appendRows(result.entries);
    empty.hidden = result.entries.length > 0;
    tableWrapper.hidden = result.entries.length === 0;
    older.hidden = result.nextBefore === null;
    controls.hidden = !treasury;
    content.hidden = false;
  }

  function addValue(label, value, detail) {
    const item = create('div');
    item.append(create('dt', label), create('dd', value));
    if (detail) item.append(create('small', detail));
    summary.append(item);
  }

  void run(() => load(false));
  return {element, focus: () => personalButton.focus(), dispose() {
    closed = true;
    root.replaceChildren();
  }};
}
