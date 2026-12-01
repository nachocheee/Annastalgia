/*
 * Annastalgia — site script.
 *
 * Security rules this file follows (please keep them if you edit it):
 *  1. Content from data/*.json is ONLY ever written with textContent or
 *     validated attributes. Never innerHTML / document.write / eval.
 *  2. Every link and image path from the data files is validated against an
 *     allowlist before it is used.
 *  3. No third-party scripts. No cookies. No localStorage.
 *     The only outside host this page talks to is your own Supabase backend.
 *  4. The page refuses to run inside another site's frame (clickjacking).
 */
(() => {
  'use strict';

  // Clickjacking guard: GitHub Pages cannot send X-Frame-Options, so refuse to render when framed.
  if (window.top !== window.self) { document.documentElement.hidden = true; return; }

  // Site root, worked out from this script's own URL so every page (and 404) finds the data files.
  const BASE = new URL('../../', document.currentScript.src);
  const FALLBACK_IMG = 'assets/img/placeholder.svg';

  // Backend (Supabase). Empty until tools/configure.py is run; the site then falls back to the data/ files.
  const CFG = window.ANNA_CONFIG || {};
  const API = /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(CFG.supabaseUrl || '') && CFG.supabaseKey ? CFG.supabaseUrl : null;

  const HOSTS = {
    stripe: ['buy.stripe.com'],
    paypal: ['www.paypal.com', 'paypal.com', 'www.paypal.me', 'paypal.me'],
    instagram: ['www.instagram.com', 'instagram.com'],
    shipping: ['tools.usps.com', 'www.ups.com', 'www.fedex.com', 'www.dhl.com']
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ---------- sanitising helpers ---------- */
  const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

  function safeUrl(value, hosts) {
    try {
      const u = new URL(str(value, 2000));
      if (u.protocol !== 'https:' || u.username || u.password) return null;
      return hosts.includes(u.hostname) ? u.href : null;
    } catch { return null; }
  }

  function safeImg(value) {
    const p = str(value, 200);
    const ok = /^assets\/img\/[A-Za-z0-9_\-./]+\.(svg|png|jpe?g|webp|avif|gif)$/i.test(p) && !p.includes('..');
    return new URL(ok ? p : FALLBACK_IMG, BASE).href;
  }

  const safeEmail = (v) => (/^[^\s@<>"']+@[^\s@<>"']+\.[A-Za-z]{2,}$/.test(str(v, 254)) ? str(v, 254) : null);
  const safeId = (v) => (/^[a-z0-9-]{1,60}$/.test(str(v, 60)) ? str(v, 60) : null);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function externalLink(node, href) {
    node.href = href;
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
  }

  async function getJSON(path) {
    const res = await fetch(new URL(path, BASE), { cache: 'no-cache', credentials: 'omit' });
    if (!res.ok) throw new Error('Could not load ' + path);
    return res.json();
  }

  async function rest(query) {
    const res = await fetch(API + '/rest/v1/' + query, { headers: { apikey: CFG.supabaseKey }, credentials: 'omit', cache: 'no-store' });
    if (!res.ok) throw new Error('backend');
    return res.json();
  }

  async function callFn(name, payload) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    try {
      const res = await fetch(API + '/functions/v1/' + name, {
        method: 'POST', headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey },
        body: JSON.stringify(payload), credentials: 'omit', referrerPolicy: 'strict-origin', signal: ctl.signal, redirect: 'error'
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    } finally { clearTimeout(timer); }
  }

  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const price = (n) => (Number.isFinite(n) && n >= 0 ? money.format(n) : '');

  /* ---------- settings (announcement, commissions, about, contact) ---------- */
  function applySettings(s) {
    const ann = s.announcement || {};
    const bar = $('[data-announce]');
    if (bar && ann.show === true && str(ann.text)) {
      bar.textContent = str(ann.text, 200);
      bar.hidden = false;
    }

    const com = s.commissions || {};
    const open = com.open === true;
    $$('[data-commission-pill]').forEach((pill) => {
      pill.textContent = open ? 'Commissions open' : 'Commissions closed';
      pill.classList.add(open ? 'is-open' : 'is-closed');
    });

    const contact = s.contact || {};
    const email = safeEmail(contact.email);
    $$('[data-email]').forEach((a) => {
      if (!email) return;
      a.href = 'mailto:' + email;
      a.textContent = email;
      const holder = a.closest('[data-email-wrap]');
      if (holder) holder.hidden = false;
    });
    const insta = safeUrl(contact.instagram, HOSTS.instagram);
    $$('[data-instagram]').forEach((a) => {
      if (!insta) return;
      externalLink(a, insta);
      const holder = a.closest('[data-instagram-wrap]');
      if (holder) holder.hidden = false;
    });

    const about = s.about || {};
    const aboutBox = $('[data-about]');
    if (aboutBox) {
      if (str(about.heading)) $('[data-about-heading]').textContent = str(about.heading, 120);
      const paras = Array.isArray(about.paragraphs) ? about.paragraphs.map((p) => str(p, 2000)).filter(Boolean) : [];
      if (paras.length) {
        const body = $('[data-about-body]');
        body.replaceChildren(...paras.slice(0, 20).map((p) => el('p', '', p)));
      }
      const img = $('[data-about-img]');
      if (img && about.image) { img.src = safeImg(about.image); img.alt = str(about.imageAlt, 200); }
      const quote = str(about.quote, 300);
      if (quote) { $('[data-about-quote]').textContent = quote; $('[data-about-quote-wrap]').hidden = false; }
    }

    const notice = $('[data-commission-notice]');
    if (notice) setupContact(open, com, contact, email);
  }

  function setupContact(open, com, contact, email) {
    const notice = $('[data-commission-notice]');
    const text = $('[data-commission-text]');
    const form = $('[data-commission-form]');
    notice.classList.add(open ? 'is-open' : 'is-closed');
    text.textContent = open
      ? str(com.openNotice, 600) || 'Commissions are open.'
      : str(com.closedNotice, 600) || 'Commissions are currently closed.';
    if (!open) { form.remove(); return; }

    form.hidden = false;
    const status = $('[data-form-status]', form);
    const button = $('button[type="submit"]', form);
    const say = (msg, kind) => { status.textContent = msg; status.className = 'form__status' + (kind ? ' is-' + kind : ''); };
    const orEmail = email ? ' or email ' + email + '.' : '.';

    // Light client-side throttle. The enforced limits live on the server (see supabase/functions).
    const shownAt = Date.now();
    let lastSent = 0;
    let sending = false;

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (sending) return;
      if (!form.reportValidity()) return;
      if (!API) { say('The form is not connected yet. Please check back soon' + orEmail, 'error'); return; }
      if (Date.now() - shownAt < 3000) { say('Please take a moment to fill in the form, then try again.', 'error'); return; }
      if (Date.now() - lastSent < 60000) { say('Please wait a minute before sending another request.', 'error'); return; }
      const f = new FormData(form);
      const payload = {};
      ['name', 'email', 'type', 'budget', 'details', '_gotcha'].forEach((k) => { payload[k] = str(f.get(k), 3000); });
      if (payload.details.length < 10) { say('Please add a little more detail about your idea.', 'error'); return; }
      sending = true; button.disabled = true; say('Sending…');
      try {
        const res = await callFn('commission-request', payload);
        if (res.status === 200) {
          lastSent = Date.now();
          form.reset();
          say('Thank you! Check your email for a confirmation and your private tracking code.', 'ok');
        } else if (res.status === 429) {
          say('Too many requests right now. Please try again later' + orEmail, 'error');
        } else if (res.status === 409) {
          say('Commissions have just closed. Please check back soon.', 'error');
        } else if (res.status === 400) {
          say('Please check the form and try again.', 'error');
        } else {
          throw new Error('send failed');
        }
      } catch {
        say('Sorry, that did not send. Please try again' + orEmail, 'error');
      } finally {
        sending = false; button.disabled = false;
      }
    });
  }

  /* ---------- products ---------- */
  function cleanProduct(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = safeId(raw.id);
    const title = str(raw.title, 120);
    if (!id || !title) return null;
    return {
      id, title,
      category: str(raw.category, 40) || 'Other',
      price: typeof raw.price === 'number' ? raw.price : NaN,
      image: safeImg(raw.image),
      alt: str(raw.alt, 200) || title,
      description: str(raw.description, 2000),
      details: str(raw.details, 200),
      sold: raw.status === 'sold',
      featured: raw.featured === true,
      stripe: safeUrl(raw.stripeLink, HOSTS.stripe),
      paypal: safeUrl(raw.paypalLink, HOSTS.paypal)
    };
  }

  function card(p) {
    const li = el('li', p.sold ? 'is-sold' : '');
    const a = el('a', 'card');
    a.href = new URL('shop.html#' + p.id, BASE).href;
    const frame = el('div', 'arch');
    const img = el('img');
    img.src = p.image; img.alt = p.alt; img.loading = 'lazy'; img.decoding = 'async';
    img.width = 400; img.height = 500;
    frame.append(img);
    if (p.sold) frame.append(el('span', 'badge', 'Sold'));
    const meta = el('div', 'card__meta');
    meta.append(el('div', 'card__cat', p.category), el('h3', 'card__title', p.title), el('div', 'card__price', price(p.price)));
    a.append(frame, meta);
    li.append(a);
    return li;
  }

  function renderGrid(list, items) {
    list.replaceChildren(...items.map(card));
  }

  function setupShop(products) {
    const list = $('[data-products="all"]');
    const filters = $('[data-filters]');
    const empty = $('[data-empty]');
    const cats = ['All', ...new Set(products.map((p) => p.category))];
    let current = 'All';

    const draw = () => {
      const items = current === 'All' ? products : products.filter((p) => p.category === current);
      renderGrid(list, items);
      empty.hidden = items.length > 0;
    };
    filters.replaceChildren(...cats.map((c) => {
      const b = el('button', 'chip', c);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(c === current));
      b.addEventListener('click', () => {
        current = c;
        $$('.chip', filters).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        draw();
      });
      return b;
    }));
    draw();

    // Product detail dialog, driven by the #id in the address bar.
    const dlg = $('[data-dialog]');
    const fill = (p) => {
      const img = $('[data-d-img]', dlg);
      img.src = p.image; img.alt = p.alt;
      $('[data-d-cat]', dlg).textContent = p.category;
      $('[data-d-title]', dlg).textContent = p.title;
      $('[data-d-price]', dlg).textContent = price(p.price);
      $('[data-d-desc]', dlg).textContent = p.description;
      $('[data-d-details]', dlg).textContent = p.details;
      const buy = $('[data-d-buy]', dlg);
      const buttons = [];
      if (p.sold) {
        buttons.push(el('p', 'pill is-closed', 'This piece has sold'));
      } else {
        if (p.stripe) { const a = el('a', 'btn btn--wide', 'Pay with card (Stripe)'); externalLink(a, p.stripe); buttons.push(a); }
        if (p.paypal) { const a = el('a', 'btn btn--ghost btn--wide', 'Pay with PayPal'); externalLink(a, p.paypal); buttons.push(a); }
        if (!buttons.length) {
          const a = el('a', 'btn btn--wide', 'Ask about this piece');
          a.href = new URL('contact.html', BASE).href;
          buttons.push(a);
        } else {
          buttons.push(el('p', 'fine', 'Checkout opens securely on Stripe or PayPal. Annastalgia never sees your card details.'));
        }
      }
      buy.replaceChildren(...buttons);
    };
    const sync = () => {
      const id = safeId(decodeURIComponent(location.hash.slice(1)));
      const p = id && products.find((x) => x.id === id);
      if (p) { fill(p); if (!dlg.open) dlg.showModal(); }
      else if (dlg.open) dlg.close();
    };
    dlg.addEventListener('close', () => {
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    $('[data-d-close]', dlg).addEventListener('click', () => dlg.close());
    window.addEventListener('hashchange', sync);
    sync();
  }

  async function loadProducts() {
    const featured = $('[data-products="featured"]');
    const all = $('[data-products="all"]');
    if (!featured && !all) return;
    try {
      const raw = API
        ? (await rest('products?select=*&status=neq.hidden&order=sort.asc,created_at.desc')).map((r) => ({
          id: r.id, title: r.title, category: r.category, price: r.price_cents / 100, image: r.image, alt: r.alt,
          description: r.description, details: r.details, status: r.status, featured: r.featured,
          stripeLink: r.stripe_link, paypalLink: r.paypal_link
        }))
        : await getJSON('data/products.json');
      const products = (Array.isArray(raw) ? raw : []).slice(0, 500).map(cleanProduct).filter(Boolean);
      if (featured) {
        const picks = products.filter((p) => p.featured && !p.sold).slice(0, 4);
        renderGrid(featured, picks.length ? picks : products.slice(0, 4));
      }
      if (all) setupShop(products);
    } catch {
      const target = featured || all;
      target.replaceChildren(el('li', 'note', 'The shop could not be loaded right now. Please refresh the page.'));
    }
  }

  /* ---------- portfolio (My Work) ---------- */
  async function loadPortfolio() {
    const list = $('[data-portfolio]');
    if (!list) return;
    let items = [];
    try {
      const raw = await getJSON('data/portfolio.json');
      items = (Array.isArray(raw) ? raw : []).slice(0, 300)
        .filter((x) => x && typeof x === 'object' && str(x.title, 120) && str(x.image));
    } catch { /* show the empty state */ }
    $('[data-portfolio-empty]').hidden = items.length > 0;
    list.replaceChildren(...items.map((x) => {
      const li = el('li');
      const fig = el('figure');
      const frame = el('div', 'arch');
      const img = el('img');
      img.src = safeImg(x.image); img.alt = str(x.alt, 200) || str(x.title, 120);
      img.loading = 'lazy'; img.decoding = 'async'; img.width = 400; img.height = 500;
      frame.append(img);
      const cap = el('figcaption');
      cap.append(el('h3', 'card__title', str(x.title, 120)));
      const sub = [str(x.medium, 80), str(String(x.year || ''), 10)].filter(Boolean).join(' · ');
      if (sub) cap.append(el('div', 'card__cat', sub));
      fig.append(frame, cap);
      li.append(fig);
      return li;
    }));
  }

  /* ---------- order / commission tracking ---------- */
  // The code is checked by the backend, which returns progress only (never personal details).
  const STAGES = {
    order: ['Order received', 'Being prepared', 'Shipped', 'Delivered'],
    commission: ['Accepted', 'Sketching', 'In progress', 'Finishing touches', 'Complete']
  };
  const STATE_TEXT = {
    pending: 'Request received — it is waiting to be reviewed. You will get an email with the decision.',
    declined: 'This request was not accepted.',
    cancelled: 'This commission was cancelled.'
  };

  function setupTrack() {
    const form = $('[data-track-form]');
    if (!form) return;
    const status = $('[data-track-status]', form);
    const result = $('[data-track-result]');
    const button = $('button', form);
    const say = (msg, kind) => { status.textContent = msg; status.className = 'form__status' + (kind ? ' is-' + kind : ''); };
    let busy = false;

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy) return;
      result.hidden = true;
      const code = str(new FormData(form).get('code'), 40).toUpperCase().replace(/\s+/g, '');
      if (!/^ANNA(-[A-Z0-9]{4}){4}$/.test(code)) { say('That does not look like a tracking code. It should look like ANNA-XXXX-XXXX-XXXX-XXXX.', 'error'); return; }
      if (!API) { say('Tracking is not connected yet. Please check back soon.', 'error'); return; }
      busy = true; button.disabled = true; say('Checking…');
      try {
        const res = await callFn('track', { code });
        if (res.status === 404) { say('No match for that code. Please check for typos and try again.', 'error'); return; }
        if (res.status === 429) { say('Too many tries. Please wait a few minutes and try again.', 'error'); return; }
        if (res.status !== 200) throw new Error('track failed');
        const entry = res.data || {};
        const type = entry.type === 'commission' ? 'commission' : 'order';
        const stages = STAGES[type];
        const active = entry.state === 'active';
        const at = Math.min(Math.max(Number.isInteger(entry.stage) ? entry.stage : 0, 0), stages.length - 1);
        $('[data-t-type]').textContent = type === 'commission' ? 'Commission' : 'Order';
        $('[data-t-title]').textContent = str(entry.title, 200) || 'Your piece';
        const steps = $('[data-t-steps]');
        steps.hidden = !active;
        steps.replaceChildren(...(active ? stages.map((label, i) => {
          const li = el('li', i < at ? 'is-done' : i === at ? 'is-current' : '', label);
          if (i === at) li.setAttribute('aria-current', 'step');
          return li;
        }) : []));
        $('[data-t-state]').textContent = active ? '' : (STATE_TEXT[entry.state] || '');
        $('[data-t-note]').textContent = str(entry.note, 1000);
        const updated = /^\d{4}-\d{2}-\d{2}$/.test(str(entry.updated, 10)) ? str(entry.updated, 10) : '';
        $('[data-t-updated]').textContent = updated ? 'Last updated ' + updated : '';
        const ship = safeUrl(entry.shippingLink, HOSTS.shipping);
        $('[data-t-ship-wrap]').hidden = !ship;
        if (ship) externalLink($('[data-t-ship]'), ship);
        result.hidden = false;
        say('');
      } catch {
        say('Tracking could not be loaded right now. Please try again in a moment.', 'error');
      } finally {
        busy = false; button.disabled = false;
      }
    });
  }

  /* ---------- start ---------- */
  $$('[data-year]').forEach((n) => { n.textContent = String(new Date().getFullYear()); });
  async function loadSettings() {
    const s = await getJSON('data/settings.json');
    if (!API) return s;
    try {
      const row = (await rest('site_settings?select=*&limit=1'))[0];
      if (row) {
        s.commissions = { open: row.commissions_open === true, openNotice: row.open_notice, closedNotice: row.closed_notice };
        s.announcement = { show: row.announcement_show === true, text: row.announcement_text };
      }
    } catch {
      s.commissions = { open: false, closedNotice: 'Commission status could not be loaded right now. Please refresh the page.' };
    }
    return s;
  }
  loadSettings().then(applySettings).catch(() => {
    const text = $('[data-commission-text]');
    if (text) text.textContent = 'Commission status could not be loaded. Please refresh the page.';
  });
  loadProducts();
  loadPortfolio();
  setupTrack();
})();
