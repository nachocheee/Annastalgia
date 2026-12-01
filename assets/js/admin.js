/*
 * Annastalgia admin view.
 * Sign-in is email + password + authenticator code (two-factor is mandatory).
 * The session is kept in memory only: closing or reloading the tab signs you out.
 * Everything is rendered with textContent — never innerHTML.
 */
(() => {
  'use strict';
  if (window.top !== window.self) return;
  const root = document.querySelector('[data-admin]');
  if (!root) return;

  const CFG = window.ANNA_CONFIG || {};
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const statusLine = $('[data-admin-status]');
  const say = (t, kind) => { statusLine.textContent = t; statusLine.className = 'form__status' + (kind ? ' is-' + kind : ''); };

  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(CFG.supabaseUrl || '') || !CFG.supabaseKey || !window.supabase) {
    say('The backend is not connected yet. See README → Backend setup.', 'error');
    return;
  }
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: true, detectSessionInUrl: false }
  });

  const ORDER_STAGES = ['Order received', 'Being prepared', 'Shipped', 'Delivered'];
  const COMMISSION_STAGES = ['Accepted', 'Sketching', 'In progress', 'Finishing touches', 'Complete'];
  const money = (c) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format((c || 0) / 100);
  const day = (iso) => String(iso || '').slice(0, 10);
  const cents = (v) => { const n = Math.round(parseFloat(v) * 100); return Number.isFinite(n) && n >= 0 ? n : null; };

  /* ---------- small form helpers ---------- */
  let uid = 0;
  function field(label, control) {
    const wrap = el('div', 'field');
    const l = el('label', '', label);
    control.id = control.id || 'a-' + (++uid);
    l.htmlFor = control.id;
    wrap.append(l, control);
    return wrap;
  }
  function input(type, value, attrs = {}) {
    const i = el(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') i.type = type;
    if (type === 'checkbox') i.checked = !!value; else i.value = value ?? '';
    Object.entries(attrs).forEach(([k, v]) => i.setAttribute(k, v));
    return i;
  }
  function select(options, value) {
    const s = el('select');
    options.forEach(([v, label]) => { const o = el('option', '', label); o.value = String(v); s.append(o); });
    s.value = String(value);
    return s;
  }
  function check(label, checked) {
    const wrap = el('label', 'check');
    const box = input('checkbox', checked);
    wrap.append(box, el('span', '', label));
    return { wrap, box };
  }
  function button(label, cls, onClick) {
    const b = el('button', 'btn ' + (cls || ''), label);
    b.type = 'button';
    b.addEventListener('click', async () => {
      b.disabled = true;
      try { await onClick(); } catch { say('Something went wrong. Please try again.', 'error'); } finally { b.disabled = false; }
    });
    return b;
  }

  async function act(action, payload, okMessage) {
    const { data } = await sb.auth.getSession();
    const token = data.session && data.session.access_token;
    if (!token) { say('Your session ended. Please reload and sign in again.', 'error'); return false; }
    say('Working…');
    const res = await fetch(CFG.supabaseUrl + '/functions/v1/admin-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey, Authorization: 'Bearer ' + token },
      body: JSON.stringify({ action, ...payload })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      say('That did not work (' + (err.error || res.status) + ').', 'error');
      return false;
    }
    say(okMessage || 'Saved.', 'ok');
    return true;
  }

  /* ---------- sign-in ---------- */
  const loginForm = $('[data-login]');
  const codeForm = $('[data-mfa]');
  const enrollBox = $('[data-enroll]');
  let factorId = null;

  loginForm.hidden = false;
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(loginForm);
    say('Signing in…');
    const { error } = await sb.auth.signInWithPassword({ email: String(f.get('email')), password: String(f.get('password')) });
    loginForm.reset();
    if (error) { say('Sign-in failed. Check your email and password.', 'error'); return; }
    const { data: factors } = await sb.auth.mfa.listFactors();
    const totp = factors && factors.totp && factors.totp.find((x) => x.status === 'verified');
    loginForm.hidden = true;
    if (totp) {
      factorId = totp.id;
      say('Enter the 6-digit code from your authenticator app.');
    } else {
      const { data: enrolled, error: enrollError } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Annastalgia ' + Date.now() });
      if (enrollError) { say('Could not start two-factor setup.', 'error'); return; }
      factorId = enrolled.id;
      $('[data-enroll-secret]').textContent = enrolled.totp.secret;
      enrollBox.hidden = false;
      say('Two-factor setup: add the key below to your authenticator app, then enter the code it shows.');
    }
    codeForm.hidden = false;
    $('input', codeForm).focus();
  });

  codeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = String(new FormData(codeForm).get('code')).replace(/\s+/g, '');
    codeForm.reset();
    if (!/^\d{6}$/.test(code)) { say('The code is 6 digits.', 'error'); return; }
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) { say('That code was not accepted. Try the next one.', 'error'); return; }
    const { data: isAdmin } = await sb.rpc('is_admin');
    if (isAdmin !== true) { await sb.auth.signOut(); say('This account is not an admin.', 'error'); return; }
    codeForm.hidden = true; enrollBox.hidden = true;
    say('');
    showApp();
  });

  /* ---------- app ---------- */
  const app = $('[data-app]');
  const panel = $('[data-panel]');
  const TABS = { Commissions: commissions, Orders: orders, Products: products, Settings: settings, 'Email log': emails };
  let current = 'Commissions';

  function showApp() {
    app.hidden = false;
    const tabs = $('[data-tabs]');
    tabs.replaceChildren(...Object.keys(TABS).map((name) => {
      const b = el('button', 'chip', name);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(name === current));
      b.addEventListener('click', () => {
        current = name;
        Array.from(tabs.children).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        refresh();
      });
      return b;
    }));
    $('[data-signout]').addEventListener('click', async () => { await sb.auth.signOut(); location.reload(); });
    refresh();
  }

  async function refresh() {
    panel.replaceChildren(el('p', 'note', 'Loading…'));
    try { panel.replaceChildren(...(await TABS[current]())); }
    catch { panel.replaceChildren(el('p', 'note', 'Could not load this view.')); }
  }

  function card(title, pillText, pillClass) {
    const c = el('article', 'acard');
    const head = el('div', 'acard__head');
    head.append(el('h3', '', title));
    if (pillText) head.append(el('span', 'pill ' + (pillClass || ''), pillText));
    c.append(head);
    return c;
  }
  const meta = (text) => el('p', 'fine', text);
  function mail(address) {
    const a = el('a', '', address);
    if (/^[^\s@<>"']+@[^\s@<>"']+$/.test(address)) a.href = 'mailto:' + address;
    return a;
  }

  /* ----- commissions ----- */
  async function commissions() {
    const { data, error } = await sb.from('commissions').select('*').order('created_at', { ascending: false }).limit(200);
    if (error) throw error;
    if (!data.length) return [el('p', 'note', 'No commission requests yet.')];
    return data.map((c) => {
      const cls = c.status === 'accepted' ? 'is-open' : c.status === 'pending' ? '' : 'is-closed';
      const box = card(c.name + ' — ' + c.kind, c.status === 'accepted' ? COMMISSION_STAGES[c.stage] : c.status, cls);
      const who = meta(day(c.created_at) + ' · Budget: ' + (c.budget || 'not given') + (c.quote_cents != null ? ' · Quote: ' + money(c.quote_cents) : '') + ' · ');
      who.append(mail(c.email));
      box.append(who, el('p', 'pre', c.details));

      if (c.status === 'pending') {
        const message = input('textarea', '', { maxlength: '1000', placeholder: 'Optional message to include in the email' });
        const quote = input('number', '', { min: '0', step: '0.01', placeholder: 'e.g. 150' });
        const decide = (accept) => async () => {
          if (!accept && !window.confirm('Decline this request and email the customer?')) return;
          const q = quote.value === '' ? null : cents(quote.value);
          if (await act('commission.decide', { id: c.id, accept, message: message.value, quoteCents: accept ? q : null },
            accept ? 'Accepted — the customer has been emailed.' : 'Declined — the customer has been emailed.')) refresh();
        };
        const row = el('div', 'btn-row');
        row.append(button('Accept', '', decide(true)), button('Decline', 'btn--ghost', decide(false)));
        box.append(field('Message to customer', message), field('Quote in USD (optional, sent if accepted)', quote), row);
      } else if (c.status === 'accepted') {
        const stage = select(COMMISSION_STAGES.map((s, i) => [i, s]), c.stage);
        const note = input('textarea', c.public_note, { maxlength: '1000' });
        const notify = check('Email this update to the customer', true);
        const row = el('div', 'btn-row');
        row.append(
          button('Save update', '', async () => { if (await act('commission.update', { id: c.id, stage: Number(stage.value), note: note.value, notify: notify.box.checked })) refresh(); }),
          button('Send new tracking code', 'btn--ghost', () => act('code.reissue', { kind: 'commission', id: c.id }, 'New code emailed.')),
          button('Cancel commission', 'btn--ghost', async () => { if (window.confirm('Cancel this commission? No email is sent.') && await act('commission.cancel', { id: c.id })) refresh(); })
        );
        box.append(field('Stage', stage), field('Note shown on the Track page', note), notify.wrap, row);
      } else if (c.public_note) {
        box.append(meta('Message sent: ' + c.public_note));
      }
      return box;
    });
  }

  /* ----- orders ----- */
  async function orders() {
    const { data, error } = await sb.from('orders').select('*').order('created_at', { ascending: false }).limit(200);
    if (error) throw error;
    const out = [];

    const add = card('Add an order by hand');
    const t = input('text', '', { maxlength: '200' }), amt = input('number', '', { min: '0', step: '0.01' });
    const nm = input('text', '', { maxlength: '200' }), em = input('email', '', { maxlength: '254' });
    const grid = el('div', 'form__row');
    grid.append(field('Piece / title', t), field('Amount (USD)', amt), field('Customer name', nm), field('Customer email (gets the tracking code)', em));
    add.append(grid, button('Create order', '', async () => {
      const amount = cents(amt.value);
      if (!t.value.trim() || amount === null) { say('Title and amount are required.', 'error'); return; }
      if (await act('order.create', { title: t.value, amountCents: amount, name: nm.value, email: em.value }, 'Order created.')) refresh();
    }));
    out.push(add);

    data.forEach((o) => {
      const box = card(o.title, o.needs_attention ? 'Needs attention' : ORDER_STAGES[o.stage], o.needs_attention ? 'is-closed' : 'is-open');
      if (o.needs_attention) box.append(el('p', 'form__status is-error', o.attention_reason));
      const who = meta(day(o.created_at) + ' · ' + money(o.amount_cents) + ' · ' + o.source + ' · ' + (o.customer_name || 'no name') + ' · ');
      who.append(mail(o.customer_email || ''));
      box.append(who);
      const s = o.shipping || {};
      const addr = [s.name, s.line1, s.line2, [s.city, s.state, s.postal].filter(Boolean).join(', '), s.country].filter(Boolean).join('\n');
      if (addr) box.append(el('p', 'pre', addr));

      const stage = select(ORDER_STAGES.map((x, i) => [i, x]), o.stage);
      const link = input('url', o.shipping_link, { maxlength: '500', placeholder: 'USPS, UPS, FedEx or DHL tracking link' });
      const note = input('textarea', o.public_note, { maxlength: '1000' });
      const notify = check('Email this update to the customer', true);
      const clear = check('Mark "needs attention" as resolved', false);
      const row = el('div', 'btn-row');
      row.append(
        button('Save update', '', async () => {
          if (await act('order.update', { id: o.id, stage: Number(stage.value), shippingLink: link.value, note: note.value, notify: notify.box.checked, clearAttention: clear.box.checked })) refresh();
        }),
        button('Send new tracking code', 'btn--ghost', () => act('code.reissue', { kind: 'order', id: o.id }, 'New code emailed.'))
      );
      const grid2 = el('div', 'form__row');
      grid2.append(field('Stage', stage), field('Carrier tracking link', link));
      box.append(grid2, field('Note shown on the Track page', note), notify.wrap);
      if (o.needs_attention) box.append(clear.wrap);
      box.append(row);
      out.push(box);
    });
    if (!data.length) out.push(el('p', 'note', 'No orders yet.'));
    return out;
  }

  /* ----- products ----- */
  const BLANK = { id: '', title: '', category: 'Paintings', price_cents: 0, image: 'assets/img/', alt: '', description: '', details: '', status: 'available', featured: false, one_of_a_kind: true, stripe_link: '', stripe_payment_link_id: '', paypal_link: '', paypal_item_name: '', sort: 100 };

  function productForm(p, isNew) {
    const box = card(isNew ? 'New product' : 'Edit: ' + p.title);
    const f = {
      id: input('text', p.id, { maxlength: '60', pattern: '[a-z0-9-]+', placeholder: 'pink-sky' }),
      title: input('text', p.title, { maxlength: '120' }),
      category: input('text', p.category, { maxlength: '40' }),
      price: input('number', (p.price_cents / 100).toFixed(2), { min: '0', step: '0.01' }),
      image: input('text', p.image, { maxlength: '200' }),
      alt: input('text', p.alt, { maxlength: '200' }),
      description: input('textarea', p.description, { maxlength: '2000' }),
      details: input('text', p.details, { maxlength: '200' }),
      status: select([['available', 'Available'], ['sold', 'Sold'], ['hidden', 'Hidden']], p.status),
      sort: input('number', p.sort, { step: '1' }),
      stripe_link: input('url', p.stripe_link, { maxlength: '300', placeholder: 'https://buy.stripe.com/…' }),
      stripe_payment_link_id: input('text', p.stripe_payment_link_id, { maxlength: '100', placeholder: 'plink_…' }),
      paypal_link: input('url', p.paypal_link, { maxlength: '300', placeholder: 'https://www.paypal.com/ncp/payment/…' }),
      paypal_item_name: input('text', p.paypal_item_name, { maxlength: '127' })
    };
    if (!isNew) f.id.readOnly = true;
    const featured = check('Show on the homepage', p.featured);
    const single = check('One of a kind (mark sold automatically after one purchase)', p.one_of_a_kind);
    const g = (...nodes) => { const r = el('div', 'form__row'); r.append(...nodes); return r; };
    box.append(
      g(field('ID (lowercase-with-dashes, permanent)', f.id), field('Title', f.title)),
      g(field('Category', f.category), field('Price (USD)', f.price)),
      g(field('Image path (upload the file to assets/img/ on GitHub)', f.image), field('Image description (alt text)', f.alt)),
      field('Description', f.description),
      g(field('Details (medium, size)', f.details), field('Status', f.status)),
      g(field('Stripe payment link', f.stripe_link), field('Stripe payment link ID', f.stripe_payment_link_id)),
      g(field('PayPal payment link', f.paypal_link), field('PayPal item name (exactly as set in PayPal)', f.paypal_item_name)),
      g(field('Sort order (lower shows first)', f.sort), el('div')),
      featured.wrap, single.wrap
    );
    const row = el('div', 'btn-row');
    row.append(button('Save product', '', async () => {
      const price = cents(f.price.value);
      if (!/^[a-z0-9-]{1,60}$/.test(f.id.value) || !f.title.value.trim() || price === null) { say('ID, title and price are required.', 'error'); return; }
      const rowData = {
        id: f.id.value, title: f.title.value.trim(), category: f.category.value.trim() || 'Other', price_cents: price,
        image: f.image.value.trim(), alt: f.alt.value.trim(), description: f.description.value.trim(), details: f.details.value.trim(),
        status: f.status.value, sort: parseInt(f.sort.value, 10) || 100, featured: featured.box.checked, one_of_a_kind: single.box.checked,
        stripe_link: f.stripe_link.value.trim(), stripe_payment_link_id: f.stripe_payment_link_id.value.trim(),
        paypal_link: f.paypal_link.value.trim(), paypal_item_name: f.paypal_item_name.value.trim()
      };
      const { error } = isNew ? await sb.from('products').insert(rowData) : await sb.from('products').update(rowData).eq('id', p.id);
      if (error) { say('Could not save the product (' + (error.code || 'error') + ').', 'error'); return; }
      say('Product saved.', 'ok'); refresh();
    }));
    if (!isNew) {
      row.append(button('Delete', 'btn--ghost', async () => {
        if (!window.confirm('Delete "' + p.title + '" permanently?')) return;
        const { error } = await sb.from('products').delete().eq('id', p.id);
        if (error) { say('Could not delete.', 'error'); return; }
        say('Deleted.', 'ok'); refresh();
      }));
    }
    row.append(button('Close', 'btn--ghost', refresh));
    box.append(row);
    return box;
  }

  async function products() {
    const { data, error } = await sb.from('products').select('*').order('sort').order('created_at', { ascending: false });
    if (error) throw error;
    const out = [button('+ Add product', '', async () => { panel.replaceChildren(productForm(BLANK, true)); })];
    data.forEach((p) => {
      const box = card(p.title, p.status, p.status === 'available' ? 'is-open' : 'is-closed');
      box.append(meta(p.category + ' · ' + money(p.price_cents) + (p.featured ? ' · featured' : '') + (p.one_of_a_kind ? ' · one of a kind' : '')));
      box.append(button('Edit', 'btn--ghost', async () => { panel.replaceChildren(productForm(p, false)); }));
      out.push(box);
    });
    if (!data.length) out.push(el('p', 'note', 'No products yet.'));
    return out;
  }

  /* ----- settings ----- */
  async function settings() {
    const { data: s, error } = await sb.from('site_settings').select('*').single();
    if (error) throw error;
    const box = card('Site settings');
    const open = check('Commissions are OPEN (the request form is shown)', s.commissions_open);
    const openNotice = input('textarea', s.open_notice, { maxlength: '600' });
    const closedNotice = input('textarea', s.closed_notice, { maxlength: '600' });
    const show = check('Show the announcement bar', s.announcement_show);
    const text = input('text', s.announcement_text, { maxlength: '200' });
    box.append(open.wrap, field('Notice when open', openNotice), field('Notice when closed', closedNotice), show.wrap, field('Announcement text', text),
      button('Save settings', '', async () => {
        const { error: e } = await sb.from('site_settings').update({
          commissions_open: open.box.checked, open_notice: openNotice.value.trim(), closed_notice: closedNotice.value.trim(),
          announcement_show: show.box.checked, announcement_text: text.value.trim()
        }).eq('id', true);
        say(e ? 'Could not save settings.' : 'Settings saved.', e ? 'error' : 'ok');
      }));
    return [box, meta('About page text, contact email and the portfolio are still edited in the data/ files on GitHub.')];
  }

  /* ----- email log ----- */
  async function emails() {
    const { data, error } = await sb.from('email_log').select('*').order('created_at', { ascending: false }).limit(100);
    if (error) throw error;
    if (!data.length) return [el('p', 'note', 'No emails sent yet.')];
    return data.map((m) => {
      const box = card(m.subject, m.ok ? 'sent' : 'failed', m.ok ? 'is-open' : 'is-closed');
      box.append(meta(String(m.created_at).slice(0, 16).replace('T', ' ') + ' · ' + m.kind + ' · to ' + m.to_email + (m.error ? ' · ' + m.error : '')));
      return box;
    });
  }
})();
