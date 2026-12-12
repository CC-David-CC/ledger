export function organizationWallets({doc, subject, create, button, field, request, price, load, message}) {
  const menu=create('section');
  const controls=create('section');
  menu.hidden=controls.hidden=true;
  let wallets=[];
  const storage=doc.defaultView.localStorage;
  const prefix='webos:party-payment:'+subject+':';
  function facts(entries) {
    const list=create('dl');list.className='transfer-details';
    for (const [key,value] of entries) list.append(create('dt',key),create('dd',value));
    return list;
  }
  function input(type,maximum) {
    const node=create('input');node.type=type;node.required=true;
    if (maximum) node.maxLength=maximum;
    return node;
  }
  function select(choices) {
    const node=create('select');
    for (const [id,name] of choices) {
      const option=create('option',name);option.value=id;node.append(option);
    }
    return node;
  }
  const onDate = value => new Date(value).toLocaleString();
  async function recover(parent,retry) {
    for (const key of Object.keys(storage).filter(key=>key.startsWith(prefix))) {
      const reference=key.slice(prefix.length);
      const receipt=await request('party-payment-receipt',{reference});
      if (receipt.status==='posted') {
        parent.append(create('p','Confirmed payment '+receipt.reference+' · '+price(receipt.amount)+' to the recipient · '+price(receipt.fee)+' fee.'));
        storage.removeItem(key);
      } else if (receipt.status==='unposted' && retry) {
        parent.append(button('Resume payment '+reference,()=>retry(reference)));
      }
    }
  }
  function matchingWallets(available,query) {
    const term=query.trim().toLowerCase();
    const reference=term.startsWith('party:') ? term.slice(6) : term;
    return available.filter(wallet=>wallet.name.toLowerCase().includes(term) ||
      (reference && wallet.business.toLowerCase().includes(reference)));
  }
  async function findOrganizations(args) {
    if (!args || typeof args.query!=='string' || !args.query.trim() || args.query.length>120 ||
        Object.keys(args).some(k=>k!=='query')) throw TypeError('Supply one organization name or reference.');
    const available=await request('party-wallets');
    const matches=matchingWallets(available.wallets,args.query);
    return {total:matches.length,wallets:matches.slice(0,5).map(({name,business})=>({name,reference:'party:'+business}))};
  }
  function payment(parent,company,reference=crypto.randomUUID()) {
    const panel=create('section'),review=create('div'),draft=create('div');
    const previous=[...parent.children].filter(node=>!node.classList.contains('wallet-payment'));
    const opener=parent.getRootNode().activeElement;
    function cancel() {
      parent.replaceChildren(...previous);
      opener?.focus();
    }
    panel.className='wallet-payment';
    panel.append(create('h3',company?'Pay from '+company.owner:'Pay an organization from my wallet'));
    const kind=select(company?[['person','Person'],['organization','Organization']]:[['organization','Organization']]);
    const lookup=input('text',64),amount=input('text',19),purpose=input('text',160);
    amount.inputMode='numeric';
    amount.pattern='[0-9]{1,19}';
    amount.title='Use a positive whole-credit amount.';
    const recipientType=field('Recipient type',kind);
    if (!company) recipientType.hidden=true;
    const recipientField=field('',lookup);
    const picker=create('div'),search=create('input'),choices=create('div'),hint=create('p');
    const known=wallets.filter(wallet=>wallet.business!==company?.business);
    search.type='search';
    search.maxLength=120;
    search.autocomplete='off';
    choices.className='wallet-choices';
    hint.setAttribute('role','status');
    if (known.length) picker.append(field('Find an organization in my wallets',search),choices);
    picker.append(hint);
    function find() {
      const matches=matchingWallets(known,search.value);
      choices.replaceChildren();
      for (const wallet of matches.slice(0,5)) {
        choices.append(button(wallet.name+' · '+wallet.business.slice(-8),()=>{
          lookup.value='party:'+wallet.business;
          search.value=wallet.name;
          choices.replaceChildren();
          hint.textContent='Selected '+wallet.name+'. Check the reference before paying.';
          amount.focus();
        }));
      }
      hint.textContent=matches.length>5 ? 'Showing five matches. Refine your search or enter a reference.'
        : matches.length ? 'Choose a wallet above or enter a different organization’s reference.'
        : 'Ask the recipient for their organization reference and enter it below.';
    }
    search.addEventListener('input',()=>{lookup.value='';find();});
    lookup.addEventListener('input',()=>{
      if (kind.value==='organization') {
        search.value='';
        choices.replaceChildren();
        hint.textContent='Check the recipient on the review screen.';
        if (!lookup.value) find();
      }
    });
    function changeType() {
      const caption=kind.value==='person'?'Recipient username':'Recipient organization reference';
      recipientField.replaceChildren(doc.createTextNode(caption),lookup);lookup.value='';
      picker.hidden=kind.value!=='organization';
      search.value='';
      if (!picker.hidden) find();
    }
    kind.addEventListener('change',changeType);changeType();
    const action=button('Review wallet payment',async () => {
      if (!lookup.reportValidity() || !amount.reportValidity() || !purpose.reportValidity()) return;
      const value=lookup.value.trim();
      if (!value) {lookup.focus();throw Error('Enter a recipient.');}
      if (!purpose.value.trim()) {purpose.focus();throw Error('Enter a payment purpose.');}
      if (BigInt(amount.value)===0n) {amount.focus();throw Error('Use a positive whole-credit amount.');}
      const recipient=await request('party-recipient',{kind:kind.value,lookup:kind.value==='person'?value.toLowerCase():value.replace(/^party:/,'')});
      const details={business:company?.business??null,target:recipient.subject,amount:amount.value.trim(),purpose:purpose.value.trim()};
      const quote=await request('party-quote',details);
      const rows=[['Acting for',quote.senderName],['Signed by',quote.signedByName??quote.signer],['Charged to',quote.sender+' · regular CC'],
        ['Recipient',quote.recipientName+' · '+quote.recipient],['Recipient receives',price(quote.amount)],
        ['WebOS Treasury fee',price(quote.fee)],['Total debit',price(quote.totalDebit)],['Available regular CC',price(quote.available)],['Payment purpose',quote.purpose]];
      if (quote.mandate) rows.push(['Mandate reference',quote.mandate],['Mandate remaining',price(quote.mandateAvailable)]);
      const confirm=button('Confirm wallet payment',async () => {
        storage.setItem(prefix+reference,'1');
        // Until the signed receipt is known, never offer to cancel a possible debit.
        confirm.disabled=edit.disabled=cancelReview.disabled=true;
        let receipt;
        try {
          receipt=await request('party-pay',{...details,fee:quote.fee,mandate:quote.mandate,reference});
        } catch (error) {
          if (![403,409,422].includes(error.status)) throw Error('Confirmation was interrupted. Reopen Organization wallets to check the receipt.');
          const previous=await request('party-payment-receipt',{reference});
          if (previous.status!=='posted') {
            storage.removeItem(prefix+reference);
            edit.disabled=cancelReview.disabled=false;
            throw error;
          }
          if (previous.sender!==quote.sender || previous.recipient!==quote.recipient || previous.amount!==quote.amount
              || previous.purpose!==quote.purpose || previous.mandate!==quote.mandate || previous.fee!==quote.fee) throw error;
          receipt=previous;
        }
        if (receipt.status!=='posted') throw Error('Refresh the statement to check this payment.');
        storage.removeItem(prefix+reference);await load(false,company?.business??null);
        message('Payment posted. Reference '+receipt.reference);
      });
      confirm.disabled=Boolean(quote.reason);
      draft.hidden=true;
      review.replaceChildren(create('h3','Review wallet payment'),facts(rows));
      if (quote.reason) review.append(create('p',quote.reason));
      const edit=button('Edit wallet payment',()=>{review.replaceChildren();draft.hidden=false;lookup.focus();});
      const cancelReview=button('Cancel wallet payment',cancel);
      review.append(confirm,edit,cancelReview);
      edit.focus({preventScroll:true});
      review.scrollIntoView({block:'nearest'});
    });
    draft.append(recipientType,picker,recipientField,field('Principal in regular CC',amount),field('Shared payment purpose',purpose),action,button('Cancel wallet payment',cancel));
    panel.append(draft,review);parent.replaceChildren(panel);
    (company ? kind : known.length ? search : lookup).focus();
  }
  async function home() {
    const result=await request('party-wallets');
    wallets=result.wallets;
    menu.replaceChildren(create('h2','Organization wallets'));
    for (const wallet of result.wallets) menu.append(button('Open '+wallet.name,()=>load(false,wallet.business)));
    const personal=create('section'),pending=create('section');
    if (result.transfers) menu.append(button('Pay an organization from my wallet',()=>payment(personal,null)));
    menu.append(pending,personal);
    await recover(pending,!result.transfers ? null : id=>{
      personal.replaceChildren(create('p','Choose the wallet used for this payment.'));
      personal.append(button('My regular wallet',()=>payment(personal,null,id)));
      for (const wallet of result.wallets) personal.append(button(wallet.name,async ()=>{
        const statement=await request('party-statement',{business:wallet.business});
        if (statement.transferFee===undefined) throw Error('Wallet transfers are unavailable.');
        if (!statement.canPay) throw Error('A payer appointment is required.');
        payment(personal,statement,id);
      }));
    });
    menu.hidden=false;
  }
  function mandateControls(parent,company) {
    const section=create('section');
    section.append(create('h3','Transfer mandates'));
    for (const m of company.mandates) {
      const end=m.closed??m.appointmentEnded;
      const state=end?'Ended '+onDate(end):m.active?'Active':'Expired';
      section.append(create('p',m.name+' · '+state+' · '+onDate(m.starts)+' through '+m.expires+' UTC'),
        facts([['Mandate reference',m.id],['Authorized by',m.authorizerName??m.authorizedBy],['Transfer limit',price(m.limit)],
          ['Debited including fees',price(m.debited)],['Remaining under this mandate',price(BigInt(m.limit)-BigInt(m.debited))]]));
    }
    if (company.isOwner && company.payers.length) {
      const people=select(company.payers.map(a=>[a.person,a.name]));
      const limit=input('text',19);limit.inputMode='numeric';
      const expires=input('date'),review=create('div');
      function current() {return company.mandates.find(m=>m.person===people.value && !m.closed);}
      const end=button('Review ending this mandate',()=>inspect(true));
      function update() {review.replaceChildren();end.hidden=!current();}
      async function inspect(ending) {
        if (!ending && (!limit.reportValidity() || !expires.reportValidity())) return;
        const payer=company.payers.find(a=>a.person===people.value);
        const prior=current(),reference=crypto.randomUUID();
        const data={business:company.business,person:payer.person,since:payer.from,previous:prior?.id??null,reference};
        if (ending && !prior) throw Error('There is no current mandate to end.');
        const caption=ending?'Confirm end of mandate':'Authorize spending mandate';
        if (!ending) {
          if (!/^[1-9][0-9]{0,18}$/.test(limit.value)) throw Error('Enter a positive whole-credit limit.');
          Object.assign(data,{limit:limit.value,expires:expires.value});
        }
        const lines=[['Organization',company.owner],['Authorized payer',payer.name],['Payer appointed',onDate(payer.from)]];
        if (prior) lines.push(['Mandate being closed',prior.id]);
        if (!ending) lines.push(['New total including all transfer fees',price(data.limit)],['Valid through',data.expires+' UTC']);
        if (ending) lines.push(['Effective','Immediately upon confirmation']);
        review.replaceChildren(facts(lines),button(caption,async ()=>{
          const receipt=await request(ending?'party-end-mandate':'party-set-mandate',data);
          if (receipt.reference!==reference) throw Error('The mandate could not be confirmed.');
          await load(false,company.business);message('Mandate recorded. Reference '+reference);
        }));
      }
      people.addEventListener('change',update);limit.addEventListener('input',update);expires.addEventListener('input',update);
      section.append(field('Appointed payer',people),field('Total transfer limit in CC',limit),field('Valid through (UTC)',expires),
        button('Review spending mandate',()=>inspect(false)),end,review);update();
    }
    if (company.isOwner && !company.payers.length) section.append(create('p','Invite a whole-organization payer in Account Management to give them a transfer mandate.'));
    if (company.isOwner || company.mandates.length) parent.append(section);
  }
  async function show(company) {
    controls.replaceChildren();
    const pending=create('div'),form=create('div');controls.append(pending,form);
    if (company.canPay && company.transferFee!==undefined) {
      const start=button('Pay from organization wallet',()=>payment(form,company));form.append(start);
      await recover(pending,id=>payment(form,company,id));
    }
    mandateControls(controls,company);controls.hidden=false;
  }
  return {menu,controls,home,show,findOrganizations};
}
