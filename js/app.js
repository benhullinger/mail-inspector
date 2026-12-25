/*
 * Mail Inspector — application.
 * State, local storage (IndexedDB), and rendering for the inbox, message view,
 * preview, inspector and the Source / Text / Headers / Attachments tabs.
 * The Compare tab is in compare-view.js.
 */
(function () {
  'use strict';

  // Bump when parsing or stored metadata changes: older records are re-parsed from their raw bytes.
  const PV = 4;
  const WIDTHS = [0, 768, 600, 414, 375, 320];
  const SCHEMES = ['light', 'dark', 'invert'];
  const TABS = ['preview', 'source', 'text', 'headers', 'files', 'compare'];
  const ACCEPT = /\.(eml|msg|oft|html?|mht|mhtml|emlx|txt|zip)$/i;

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = Inspect.escHtml;
  const app = $('#app');
  const main = $('#main');
  const listEl = $('#list');
  const phone = window.matchMedia('(max-width: 760px)');
  const wide = window.matchMedia('(min-width: 1181px)');

  const ICON = {
    clip: '<svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8.5 5.5 5.2 8.8a1.8 1.8 0 0 1-2.6-2.6L6.4 2.4a1.2 1.2 0 0 1 1.7 1.7L4.6 7.6"/></svg>',
    download: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 1v7M3 5.5 6 8.5l3-3M1.5 11h9"/></svg>',
    trash: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1.5 3h9M4.5 3V1.5h3V3M2.5 3l.6 7.5h5.8L9.5 3"/></svg>',
    back: '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 2 4 7l5 5"/></svg>',
    image: '<svg width="13" height="11" viewBox="0 0 13 11" fill="none" stroke="currentColor" stroke-width="1.4"><rect x=".7" y=".7" width="11.6" height="9.6" rx="1"/><path d="m1 9 3.4-3.6 2.4 2.4L9 5.5l3 3"/><circle cx="4" cy="3.6" r="1"/></svg>',
    panel: '<svg width="13" height="11" viewBox="0 0 13 11" fill="none" stroke="currentColor" stroke-width="1.4"><rect x=".7" y=".7" width="11.6" height="9.6" rx="1"/><path d="M8 1v9"/></svg>',
    open: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5 2H2v8h8V7M7 1.5h3.5V5M10.5 1.5 5.5 6.5"/></svg>',
    sun: '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="6" cy="6" r="2.3"/><path d="M6 .5v1.6M6 9.9v1.6M.5 6h1.6M9.9 6h1.6M2.1 2.1l1.1 1.1M8.8 8.8l1.1 1.1M2.1 9.9l1.1-1.1M8.8 3.2l1.1-1.1"/></svg>',
    moon: '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><path d="M10.5 7.6A4.8 4.8 0 0 1 4.4 1.5a4.8 4.8 0 1 0 6.1 6.1Z"/></svg>',
    invert: '<svg width="12" height="12" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6 1a5 5 0 0 1 0 10Z" fill="currentColor"/></svg>',
    error: '<svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7.5" fill="currentColor"/><path d="m5.3 5.3 5.4 5.4m0-5.4-5.4 5.4" stroke="var(--surface)" stroke-width="1.8"/></svg>',
    warn: '<svg width="17" height="16" viewBox="0 0 17 16"><path d="M8.5.8 16.4 15H.6Z" fill="currentColor"/><path d="M8.5 5.6v4.6" stroke="var(--surface)" stroke-width="1.8"/><circle cx="8.5" cy="12.4" r="1.1" fill="var(--surface)"/></svg>',
    info: '<svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 7v4.8" stroke="currentColor" stroke-width="1.8"/><circle cx="8" cy="4.6" r="1.1" fill="currentColor"/></svg>',
    pass: '<svg width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7.5" fill="currentColor"/><path d="m4.6 8.2 2.3 2.3 4.6-4.9" fill="none" stroke="var(--surface)" stroke-width="1.8"/></svg>',
  };
  const LEVEL_WORD = { error: ['error', 'errors'], warn: ['warning', 'warnings'], info: ['tip', 'tips'], pass: ['passed', 'passed'] };

  /* ── Preferences (per browser) ────────────────────────────────────── */

  const prefs = Object.assign(
    { width: 0, scheme: 'light', images: true, insp: true, itab: 'checks', tab: 'preview', sidebar: true, wrap: true, last: null },
    readPrefs()
  );
  function readPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem('mi-prefs') || '{}');
      if (!('width' in p) && localStorage.getItem('mi-mobile') === '1') p.width = 375; // v1 setting
      return p && typeof p === 'object' ? p : {};
    } catch (e) { return {}; }
  }
  function savePrefs() { try { localStorage.setItem('mi-prefs', JSON.stringify(prefs)); } catch (e) { /* private mode */ } }

  /* ── Storage (IndexedDB, same database as v1) ─────────────────────── */

  const DB = (() => {
    let opening = null;
    function open() {
      if (!opening) {
        opening = new Promise((resolve, reject) => {
          let req;
          try { req = indexedDB.open('mail-inspector-v1', 1); } catch (e) { reject(e); return; }
          req.onupgradeneeded = () => {
            const s = req.result.createObjectStore('emails', { keyPath: 'id' });
            s.createIndex('added', 'added');
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
          req.onblocked = () => reject(new Error('Storage is blocked by another tab.'));
        });
      }
      return opening;
    }
    async function run(mode, fn) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('emails', mode);
        const req = fn(tx.objectStore('emails'));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    }
    return {
      all: () => run('readonly', s => s.getAll()),
      put: rec => run('readwrite', s => s.put(rec)),
      del: id => run('readwrite', s => s.delete(id)),
    };
  })();

  let storageWarned = false;
  function persist(rec) {
    DB.put(rec).catch(() => {
      if (!storageWarned) { storageWarned = true; toast('This browser isn’t letting the page save, so emails will be gone after a reload.', { error: true }); }
    });
  }

  /* ── State ────────────────────────────────────────────────────────── */

  let emails = [];   // records, newest first
  let activeId = null;
  let cur = null;    // { rec, p, a, hi, checks, rt, files, … }
  let query = '';

  const newId = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);

  function parseBytes(type, u8, name) {
    if (type === 'msg') return Msg.parse(u8);
    if (type === 'html') return Mime.parseHtml(u8, name);
    return Mime.parseEml(u8);
  }

  function parseRecord(rec) {
    let u8 = new Uint8Array(rec.raw);
    if (/\.emlx$/i.test(rec.name)) u8 = stripEmlx(u8);
    // A zip holds index.html and its assets; `entry` says which page when it has several.
    let p = rec.type === 'zip' ? Zip.openBundle(u8, rec.name, rec.entry) : parseBytes(rec.type, u8, rec.name);
    for (const idx of rec.path || []) {
      const att = p.attachments[idx];
      if (!att) throw new Error('The attached message is missing.');
      p = att.message || parseBytes(Mime.sniff(att.data, att.name), att.data, att.name);
    }
    return p;
  }

  function stripEmlx(u8) {
    // Apple Mail .emlx: first line is the byte count, then the RFC 822 message.
    const nl = u8.indexOf(0x0a);
    return nl > 0 && nl < 12 && /^\d+\s*$/.test(Mime.bytesToBin(u8.subarray(0, nl))) ? u8.subarray(nl + 1) : u8;
  }

  function errorMessage(rec, err) {
    const m = Mime.emptyMessage(rec.type || 'eml');
    m.subject = rec.name;
    m.notes = ['This file could not be read: ' + err.message];
    m.text = 'This file could not be read.\n\n' + err.message;
    return m;
  }

  function referenced(p) {
    if (p.bundle) return p.attachments.map(a => p.bundle.used.includes(a.path));
    const html = (p.html || '').toLowerCase();
    return p.attachments.map(a =>
      (!!a.contentId && html.includes('cid:' + a.contentId.toLowerCase())) ||
      (!!a.contentLocation && html.includes(a.contentLocation.toLowerCase())));
  }

  function computeMeta(p) {
    const a = Inspect.analyze(p);
    const s = Inspect.summarize(Inspect.buildChecks(a, p, Inspect.headerInfo(p.headers || []), null));
    const refs = referenced(p);
    return {
      snippet: a.preview.text.slice(0, 140),
      print: Compare.fingerprint(a.flat), // for spotting other versions of the same email
      issues: { error: s.error, warn: s.warn },
      files: p.bundle ? 0 : p.attachments.filter((att, i) => !refs[i] && !(att.inline && /^image\//.test(att.mime))).length,
    };
  }

  /* ── Adding emails ────────────────────────────────────────────────── */

  let lastAdded = 0;
  function addBytes(buffer, name, extra) {
    const u8 = new Uint8Array(buffer);
    const type = Mime.sniff(/\.emlx$/i.test(name) ? stripEmlx(u8) : u8, name);
    lastAdded = Math.max(Date.now(), lastAdded + 1); // no two alike, so the inbox keeps its order
    const rec = Object.assign({ id: newId(), name, type, raw: buffer, pv: PV, added: lastAdded, size: u8.length }, extra);
    rec.parsed = parseRecord(rec);
    rec.meta = computeMeta(rec.parsed);
    emails.unshift(rec);
    persist(rec);
    return rec;
  }

  // Adds one file: { added, failed: [{ name, why }], skipped }. A zip becomes one inbox item
  // per index.html it holds, plus one per email file, and one bad file doesn't stop the rest.
  function addAny(buffer, name) {
    const u8 = new Uint8Array(buffer);
    if (Mime.sniff(u8, name) !== 'zip') return { added: [addBytes(buffer, name)], failed: [], skipped: 0 };
    const { found, failed, skipped } = Zip.unpack(u8, name);
    const added = [], bad = failed.map(f => ({ name: f.name, why: f.error.message }));
    for (const it of found.reverse()) { // the first one ends up at the top of the inbox
      const d = it.data, whole = d.byteLength === d.buffer.byteLength;
      try { added.unshift(addBytes(whole ? d.buffer : d.slice().buffer, it.name, it.entry ? { entry: it.entry } : null)); }
      catch (err) { console.error(err); bad.push({ name: it.entry || it.name, why: err.message }); }
    }
    if (!added.length && !bad.length) throw new Error('there’s no .html, .eml or .msg file in it.');
    return { added, failed: bad, skipped };
  }

  async function addFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    const added = [], failed = [];
    let skipped = 0;
    busy(true);
    for (const f of files) {
      if (f.name && /\.[a-z0-9]{2,5}$/i.test(f.name) && !ACCEPT.test(f.name)) {
        failed.push({ name: f.name, why: 'it isn’t an email file. Use .eml, .msg, .html or a .zip.' });
        continue;
      }
      try {
        const r = addAny(await f.arrayBuffer(), f.name || 'Untitled.eml');
        added.push(...r.added);
        failed.push(...r.failed);
        skipped += r.skipped;
      } catch (err) {
        console.error(err);
        failed.push({ name: f.name, why: err.message });
      }
    }
    busy(false);
    announce(added, failed, skipped, files);
  }

  // One message for everything that was just added, and what couldn't be.
  function announce(added, failed, skipped, files) {
    const bad = !failed.length ? '' : failed.length === 1 ? `Couldn’t read ${failed[0].name}: ${failed[0].why}`
      : `Couldn’t read ${failed.length} files: ${failed.slice(0, 3).map(f => f.name).join(', ')}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}.`;
    // The Compare tab asked for this file, or was waiting for one.
    const asked = cur && cur.tab === 'compare' && (compareWith === activeId || compareView.waiting()) ? cur.rec : null;
    compareWith = null;
    if (!added.length) { toast(bad, { error: true }); return; }
    if (asked) {
      compare(added[0], asked);
      if (bad) toast(bad, { error: true });
      return;
    }
    const isNew = new Set(added.map(r => r.id));
    // Dropped R1 and R2 together, or R2 when R1 is already here: offer to compare them.
    const next = added.slice().sort((a, b) => Compare.order(b, a)).find(r => Compare.partner(r, emails));
    renderList();
    open((next || added[0]).id);
    const label = added.length === 1 ? `Added ${truncate(added[0].parsed.subject || added[0].name, 60)}`
      : `Added ${added.length} emails${files.length === 1 ? ` from ${files[0].name}` : ''}`;
    const left = skipped ? ` ${skipped} more ${skipped === 1 ? 'was' : 'were'} left out, because that’s a lot to add at once.` : '';
    if (bad || left) { toast(`${label}. ${bad}${left}`.trim(), { error: !!bad }); return; }
    if (!next || cur.tab === 'compare') { toast(label); return; }
    const old = Compare.partner(next, emails);
    toast(added.length > 1 && isNew.has(old.id) ? `${label}. They look like versions of the same email.` : `${label}. It looks like another version of ${truncate(old.name, 40)}.`,
      { action: 'Compare', onAction: () => { open(next.id); showTab('compare'); } });
  }

  // A dropped or chosen folder (say, a zip that Safari unpacked) is packed
  // into a zip so it's stored and opened like one.
  async function folderToZip(name, entries) {
    const files = [];
    let bytes = 0;
    for (const { path, file } of entries) {
      if (Zip.isJunk(path)) continue;
      bytes += file.size;
      if (files.length >= 3000 || bytes > 300 * 1024 * 1024) throw new Error(`${name} is too big to open. Pick the folder with the email’s index.html.`);
      files.push({ name: path, data: new Uint8Array(await file.arrayBuffer()) });
    }
    return new File([Zip.build(files)], name + '.zip', { type: 'application/zip' });
  }

  async function readDirEntry(dir, prefix, out) {
    const reader = dir.createReader();
    for (;;) {
      const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
      if (!batch.length) return out;
      for (const en of batch) {
        if (en.isDirectory) await readDirEntry(en, prefix + en.name + '/', out);
        else out.push({ path: prefix + en.name, file: await new Promise((ok, no) => en.file(ok, no)) });
        if (out.length > 3000) return out;
      }
    }
  }

  async function addDropped(dt) {
    const items = [...(dt.items || [])].filter(it => it.kind === 'file');
    const entries = items.map(it => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null));
    if (!entries.some(en => en && en.isDirectory)) { addFiles(dt.files); return; }
    // Entries must be taken during the drop event; reading them can happen after.
    const files = [];
    busy(true);
    try {
      for (let i = 0; i < entries.length; i++) {
        const en = entries[i];
        if (en && en.isDirectory) files.push(await folderToZip(en.name, await readDirEntry(en, '', [])));
        else if (en) files.push(await new Promise((ok, no) => en.file(ok, no)));
      }
    } catch (err) {
      busy(false);
      toast(`Couldn’t read the folder: ${err.message}`, { error: true });
      return;
    }
    busy(false);
    addFiles(files);
  }

  function addSample(round) {
    const { name, bytes } = MailSample.rounds[round || 0];
    const rec = addBytes(bytes().buffer, name, { sample: true });
    try { localStorage.setItem('mi-sample-shown', '1'); } catch (e) { /* ignore */ }
    return rec;
  }

  function addPasted(src) {
    const isEml = /^(?:[A-Za-z][\w-]*:[^\n]*\r?\n(?:[ \t][^\n]*\r?\n)*)+\r?\n/.test(src) &&
      /^(from|subject|to|date|mime-version|received|return-path|content-type|message-id):/im.test(src);
    const isHtml = /<(html|body|table|div|p|a|img|span|!doctype)\b/i.test(src);
    if (!isEml && !isHtml) return false;
    const stamp = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const name = isEml ? `Pasted email ${stamp}.eml` : `Pasted HTML ${stamp}.html`;
    announce([addBytes(new TextEncoder().encode(src).buffer, name)], [], 0, []);
    return true;
  }

  /* ── Removing (with undo) ─────────────────────────────────────────── */

  function remove(ids) {
    const removed = emails.filter(e => ids.includes(e.id));
    if (!removed.length) return;
    const pos = emails.findIndex(e => e.id === activeId);
    emails = emails.filter(e => !ids.includes(e.id));
    removed.forEach(r => DB.del(r.id).catch(() => {}));
    if (activeId && ids.includes(activeId)) {
      const next = emails[Math.min(Math.max(pos, 0), emails.length - 1)];
      closeMessage();
      if (next && !phone.matches) open(next.id);
      else { renderWelcome(); setView('list'); }
    } else if (cur) {
      // One of the open email's other versions may be gone.
      $('#tab-compare').outerHTML = compareTab();
      showTab(cur.tab, true);
    }
    renderList();
    const label = removed.length === 1 ? `Deleted “${truncate(removed[0].parsed.subject || removed[0].name, 40)}”` : `Deleted ${removed.length} emails`;
    toast(label, { action: 'Undo', onAction: () => restore(removed) });
  }

  function restore(list) {
    for (const r of list) { if (!emails.some(e => e.id === r.id)) { emails.push(r); persist(r); } }
    emails.sort((a, b) => b.added - a.added);
    renderList();
    open(list[0].id);
  }

  /* ── Inbox list ───────────────────────────────────────────────────── */

  // The file an email came from, and which page of it if a zip has several.
  function fileLabel(rec) {
    const b = rec.parsed.bundle;
    return rec.name + (b && b.pages > 1 ? ' › ' + b.entry : '');
  }

  // Files have no sender, so they go by their name.
  function senderLabel(rec) {
    const p = rec.parsed, f = p.from && p.from[0];
    if (f) return f.name || f.address;
    if (p.bundle) return p.bundle.name || 'Zip file';
    return p.kind === 'html' ? rec.name.replace(/\.html?$/i, '') : 'Unknown sender';
  }

  function shortDate(v) {
    const d = new Date(v);
    if (isNaN(d)) return '';
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function fullDate(v) {
    const d = new Date(v);
    if (isNaN(d)) return '';
    return d.toLocaleString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  const itemEl = id => (id ? listEl.querySelector(`.item[data-id="${CSS.escape(id)}"]`) : null);

  function renderList() {
    // Redrawing the list would drop keyboard focus, so it's put back afterwards.
    const focused = listEl.contains(document.activeElement) && document.activeElement.closest('.item');
    drawList();
    const el = focused && (itemEl(focused.dataset.id) || itemEl(activeId));
    if (el) el.focus({ preventScroll: true });
  }

  function drawList() {
    $('#count').textContent = emails.length;
    $('#clear-btn').hidden = emails.length < 2;
    const q = query.trim().toLowerCase();
    const shown = q ? emails.filter(e => {
      const p = e.parsed;
      return [p.subject, e.name, e.meta && e.meta.snippet, ...(p.from || []).concat(p.to || []).map(Mime.formatAddress)]
        .join(' ').toLowerCase().includes(q);
    }) : emails;
    if (!emails.length) {
      listEl.innerHTML = '<div class="list-empty">No emails yet.<br>Add a file or paste a message.</div>';
      return;
    }
    if (!shown.length) {
      listEl.innerHTML = `<div class="list-empty">Nothing matches “${esc(query)}”.</div>`;
      return;
    }
    // Emails with the same subject also show their file name, to tell versions apart.
    const alike = new Map();
    emails.forEach(e => alike.set(e.parsed.subject, (alike.get(e.parsed.subject) || 0) + 1));
    listEl.innerHTML = shown.map(e => {
      const p = e.parsed, m = e.meta || {};
      const on = e.id === activeId;
      const issues = m.issues ? m.issues.error + m.issues.warn : 0;
      const subject = p.subject || '(no subject)';
      return `<div class="item${on ? ' active' : ''}" role="option" aria-selected="${on}" tabindex="${on ? 0 : -1}" data-id="${esc(e.id)}">
        <div class="it-top"><span class="it-from">${esc(senderLabel(e))}</span><time class="it-date" datetime="${esc(p.date || '')}">${esc(shortDate(p.date || e.added))}</time></div>
        <div class="it-subj">${esc(subject)}</div>
        ${m.snippet ? `<div class="it-snip">${esc(m.snippet)}</div>` : ''}
        <div class="it-meta">
          <span class="badge badge-${e.type}">${esc(e.type)}</span>
          ${e.sample ? '<span class="badge badge-sample">Sample</span>' : ''}
          ${m.files ? `<span class="it-att" title="${m.files} attachment${m.files > 1 ? 's' : ''}">${ICON.clip}${m.files}</span>` : ''}
          ${alike.get(p.subject) > 1 && fileLabel(e) !== senderLabel(e) && (p.kind !== 'html' || p.bundle) ? `<span class="it-file" title="${esc(fileLabel(e))}">${esc(p.bundle ? p.bundle.entry : e.name)}</span>` : ''}
          ${issues ? `<span class="it-issues ${m.issues.error ? 'is-err' : 'is-warn'}">${issues} to fix</span>` : ''}
        </div>
        <button class="it-del" data-act="delete" data-id="${esc(e.id)}" aria-label="Delete ${esc(subject)}" title="Delete">×</button>
      </div>`;
    }).join('');
  }

  function moveSelection(step) {
    const ids = $$('.item', listEl).map(el => el.dataset.id);
    if (!ids.length) return;
    let i = ids.indexOf(activeId);
    i = i < 0 ? 0 : Math.max(0, Math.min(ids.length - 1, i + step));
    const inList = listEl.contains(document.activeElement);
    open(ids[i]);
    const el = itemEl(ids[i]);
    if (el) { el.scrollIntoView({ block: 'nearest' }); if (inList) el.focus(); }
  }

  /* ── Welcome / empty state ────────────────────────────────────────── */

  function renderWelcome() {
    main.innerHTML = `<section class="welcome">
      <div class="welcome-card">
        <div class="welcome-drop" id="welcome-drop">
          <svg width="56" height="44" viewBox="0 0 56 44" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><rect x="2" y="2" width="52" height="40" rx="1"/><path d="m2 6 26 19L54 6"/></svg>
          <h1>Drop an email to inspect it</h1>
          <p>Outlook .msg, .eml, a saved .html email, or a .zip with index.html and its assets folder. You can also paste the source with <kbd>Ctrl</kbd>&nbsp;<kbd>V</kbd>.</p>
          <div class="welcome-actions">
            <button class="btn btn-primary" data-act="pick">Choose files</button>
            <button class="btn" data-act="pick-folder">Choose a folder</button>
            <button class="btn" data-act="sample">Load the sample</button>
          </div>
        </div>
        <ul class="welcome-list">
          <li><b>Preview</b><span>Phone and desktop widths, dark mode, inverted colors and images blocked.</span></li>
          <li><b>Check</b><span>Gmail clipping, alt text, broken links, Outlook-only buttons, unfilled merge tags and more.</span></li>
          <li><b>Compare</b><span>Two rounds of the same email side by side, with every changed word, link and image marked.</span></li>
          <li><b>Read</b><span>Every header, SPF, DKIM and DMARC results, the source, and attachments.</span></li>
        </ul>
        <p class="welcome-private">Files are read in this browser and kept in its local storage. Nothing is uploaded.</p>
      </div>
    </section>`;
  }

  /* ── Message view ─────────────────────────────────────────────────── */

  function closeMessage() {
    compareView.close();
    makeRoom(false);
    if (cur) cur.files.free();
    cur = null;
    activeId = null;
  }

  function open(id) {
    const rec = emails.find(e => e.id === id);
    if (!rec) return;
    if (cur && cur.rec.id === id) { setView('detail'); return; }
    closeMessage();
    activeId = id;
    prefs.last = id;
    savePrefs();
    const p = rec.parsed;
    const a = Inspect.analyze(p);
    const hi = Inspect.headerInfo(p.headers || []);
    cur = { rec, p, a, hi, rt: null, files: Assets.of(p), bgLoads: new Map(), refs: referenced(p), focus: { key: '', n: 0 } };
    cur.checks = Inspect.buildChecks(a, p, hi, null);
    renderMessage();
    renderList();
    setView('detail');
  }

  function setView(v) {
    app.dataset.view = v;
    if (v === 'list' && phone.matches) {
      const el = itemEl(activeId);
      if (el) el.scrollIntoView({ block: 'nearest' });
    }
  }

  function addrHtml(list, limit) {
    if (!list || !list.length) return '<span class="meta-line">—</span>';
    const one = x => `<span class="addr">${x.name ? `<b>${esc(x.name)}</b>` : ''}${x.address ? `<span class="mono">${x.name ? '&lt;' + esc(x.address) + '&gt;' : esc(x.address)}</span>` : ''}</span>`;
    if (!limit || list.length <= limit) return list.map(one).join('');
    return list.slice(0, limit).map(one).join('') +
      `<button class="more-btn" data-act="more-addr" data-hidden="${esc(JSON.stringify(list.slice(limit)))}">+${list.length - limit} more</button>`;
  }

  function counts() {
    const s = Inspect.summarize(cur.checks);
    return { s, issues: s.error + s.warn };
  }

  function renderMessage() {
    const { rec, p, a } = cur;
    const isFile = p.kind === 'html';
    const rows = [];
    if (!isFile) {
      rows.push(['From', addrHtml(p.from, 0)]);
      rows.push(['To', addrHtml(p.to, 4)]);
      if (p.cc.length) rows.push(['Cc', addrHtml(p.cc, 4), 'opt']);
      if (p.bcc.length) rows.push(['Bcc', addrHtml(p.bcc, 4), 'opt']);
      if (p.replyTo.length && Mime.formatAddress(p.replyTo[0]) !== Mime.formatAddress(p.from[0])) rows.push(['Reply-To', addrHtml(p.replyTo, 2), 'opt']);
    }
    const metaBits = [];
    if (p.date) metaBits.push(`<b>${esc(fullDate(p.date))}</b>`);
    metaBits.push(esc(Inspect.fmtSize(rec.size || 0)));
    if (p.bundle) {
      metaBits.push(`${esc(rec.name)} › ${esc(p.bundle.entry)}`);
      metaBits.push(`${p.attachments.length} other file${p.attachments.length === 1 ? '' : 's'}`);
    } else metaBits.push(esc(rec.name));
    if (p.messageClass && p.messageClass !== 'IPM.Note') metaBits.push(esc(p.messageClass));
    rows.push([isFile ? 'File' : 'Date', `<span class="meta-line" title="${esc((p.headers.find(h => /^date$/i.test(h.name)) || {}).value || '')}">${metaBits.join(' · ')}</span>`]);
    if (a.hasHtml || p.text) {
      rows.push(['Preview', a.preview.text
        ? `<span class="snippet"><q>${esc(truncate(a.preview.text, 150))}</q></span>${a.preview.hidden ? '<span class="chip chip-ok">hidden preheader</span>' : ''}`
        : '<span class="snippet">No preview text</span>', 'opt']);
    }
    if (p.notes && p.notes.length) rows.push(['Note', esc(p.notes.join(' ')), 'notes']);

    const fileCount = p.attachments.length;
    main.innerHTML = `<article class="msg">
      <header class="msg-head">
        <div class="msg-top">
          <button class="btn-back" data-act="back">${ICON.back}<span>Inbox</span></button>
          <h1 class="subject">${esc(p.subject || '(no subject)')}</h1>
          <div class="msg-actions">
            <button class="btn" data-act="download-original" title="Download the original file">${ICON.download}<span>Original</span></button>
            <button class="btn" data-act="delete-current" title="Delete (Del)">${ICON.trash}<span>Delete</span></button>
          </div>
        </div>
        <dl class="hgrid">${rows.map(([k, v, cls]) => `<dt class="${cls || ''}">${k}</dt><dd class="${cls || ''}">${v}</dd>`).join('')}</dl>
      </header>
      <div class="tabs" role="tablist" aria-label="Message views">
        ${tabBtn('preview', 'Preview')}${tabBtn('source', 'Source')}${tabBtn('text', 'Text')}
        ${tabBtn('headers', 'Headers', p.headers.length || '')}${tabBtn('files', p.bundle ? 'Files' : 'Attachments', fileCount || '')}
        ${compareTab()}
      </div>
      <div class="panes">
        <section class="pane" id="pane-preview" role="tabpanel" aria-label="Preview">${previewPaneHtml()}</section>
        <section class="pane" id="pane-source" role="tabpanel" aria-label="Source" hidden></section>
        <section class="pane" id="pane-text" role="tabpanel" aria-label="Plain text" hidden></section>
        <section class="pane" id="pane-headers" role="tabpanel" aria-label="Headers" hidden></section>
        <section class="pane" id="pane-files" role="tabpanel" aria-label="Attachments" hidden></section>
        <section class="pane" id="pane-compare" role="tabpanel" aria-label="Compare" hidden></section>
      </div>
    </article>`;
    cur.rendered = {};
    initPreview();
    // Going through the inbox on the Compare tab: emails with nothing to compare open in Preview.
    const nothing = prefs.tab === 'compare' && !Compare.partner(rec, emails);
    showTab(TABS.includes(prefs.tab) && !nothing ? prefs.tab : 'preview', nothing);
  }

  function tabBtn(id, label, n) {
    return `<button class="tab" role="tab" id="tab-${id}" data-tab="${id}" aria-controls="pane-${id}" aria-selected="false">${label}${n !== undefined && n !== '' ? ` <span class="n">${n}</span>` : ''}</button>`;
  }

  const compareTab = () => tabBtn('compare', 'Compare', Compare.versions(cur.rec, emails).length || '');

  function showTab(id, passing) {
    if (!cur) return;
    cur.tab = id;
    if (!passing) { prefs.tab = id; savePrefs(); }
    main.firstElementChild.dataset.tab = id;
    for (const t of TABS) {
      const btn = $('#tab-' + t), pane = $('#pane-' + t);
      if (!btn || !pane) continue;
      btn.setAttribute('aria-selected', String(t === id));
      btn.tabIndex = t === id ? 0 : -1;
      pane.hidden = t !== id;
    }
    $('#tab-' + id).scrollIntoView({ block: 'nearest', inline: 'nearest' }); // the tabs scroll sideways on phones
    if (!cur.rendered[id]) {
      cur.rendered[id] = true;
      if (id === 'source') renderSource();
      if (id === 'text') renderText();
      if (id === 'headers') renderHeaders();
      if (id === 'files') renderFiles();
    }
    if (id === 'preview' && cur.rt && !cur.rt.seen) requestAnimationFrame(measure); // sizes were unknown while it was hidden
    makeRoom(id === 'compare' && compareView.show($('#pane-compare'), cur));
    if (id === 'compare' && $('#toast').dataset.action === 'Compare') $('#toast').classList.remove('show'); // the offer was taken
  }

  // Two emails side by side need the width, so while comparing the inbox steps aside unless
  // the window is very wide. The button in the top bar brings it back, and that's remembered.
  let comparing = false;
  function makeRoom(on) {
    comparing = !!on;
    const inbox = !on ? prefs.sidebar : prefs.cmpSidebar === undefined ? window.innerWidth >= 1700 : prefs.cmpSidebar;
    app.classList.toggle('sb-off', !inbox);
  }

  function compare(rec, other) {
    compareView.pair(rec, other);
    renderList();
    open(rec.id);
    showTab('compare');
  }

  /* ── Preview ──────────────────────────────────────────────────────── */

  function previewPaneHtml() {
    const { issues, s } = counts();
    const pillCls = s.error ? 'is-err' : s.warn ? 'is-warn' : 'is-ok';
    return `<div class="pv-bar">
        <div class="seg seg-width" role="group" aria-label="Preview width">
          ${WIDTHS.map(w => `<button data-act="width" data-w="${w}" aria-pressed="${prefs.width === w}" title="${w ? w + ' px wide' : 'Fill the available space'}">${w || 'Fit'}</button>`).join('')}
        </div>
        <div class="seg" role="group" aria-label="Color scheme">
          <button data-act="scheme" data-s="light" aria-pressed="${prefs.scheme === 'light'}" title="As designed, light mode">${ICON.sun}Light</button>
          <button data-act="scheme" data-s="dark" aria-pressed="${prefs.scheme === 'dark'}" title="Uses the email’s own dark-mode CSS (prefers-color-scheme), like Apple Mail">${ICON.moon}Dark</button>
          <button data-act="scheme" data-s="invert" aria-pressed="${prefs.scheme === 'invert'}" title="Approximates clients that invert colors themselves, like Outlook and the Gmail apps">${ICON.invert}Inverted</button>
        </div>
        <button class="tog" data-act="images" aria-pressed="${prefs.images}" title="Block images, the way many clients do by default (B)">${ICON.image}<span>${prefs.images ? 'Images on' : 'Images blocked'}</span></button>
        <span class="pv-note" id="pv-note"></span>
        <button class="tog insp-btn" data-act="toggle-insp" aria-expanded="false" aria-controls="insp">${ICON.panel}Inspect <span class="pill ${pillCls}" id="insp-pill">${issues || '✓'}</span></button>
      </div>
      <div class="pv-body" id="pv-body">
        <div class="stage" id="stage">
          <div class="device" id="device">
            <div class="device-cap" id="device-cap"></div>
            <iframe class="frame" id="frame" title="Email preview" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"></iframe>
            <div class="handle" id="handle" role="separator" aria-orientation="vertical" aria-label="Preview width" tabindex="0" title="Drag to resize"></div>
          </div>
        </div>
        <aside class="insp" id="insp" aria-label="Inspector"></aside>
      </div>`;
  }

  function toggleImages() {
    prefs.images = !prefs.images;
    savePrefs();
    const btn = $('[data-act="images"]');
    btn.setAttribute('aria-pressed', String(prefs.images));
    btn.querySelector('span').textContent = prefs.images ? 'Images on' : 'Images blocked';
    renderFrame();
    renderInspector();
    if (cur.tab === 'compare') showTab('compare');
  }

  function initPreview() {
    applyWidth();
    setInspector(wide.matches ? prefs.insp : false, false);
    renderInspector();
    renderFrame();
    const handle = $('#handle');
    handle.addEventListener('pointerdown', startResize);
    handle.addEventListener('keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const w = $('#device').getBoundingClientRect().width;
      setWidth(Math.round(w + (e.key === 'ArrowRight' ? 10 : -10)));
    });
  }

  function renderFrame() {
    const frame = $('#frame');
    if (!frame || !cur) return;
    const p = cur.p;
    const html = p.html && p.html.trim() ? p.html
      : Inspect.textToHtml(p.text && p.text.trim() ? p.text : 'This message has no readable body.');
    cur.rt = null;
    const doc = Inspect.renderDoc(html, {
      scheme: prefs.scheme, images: prefs.images, resolve: cur.files.resolve, stylesheet: cur.files.stylesheet,
      colorSchemeMeta: cur.a.dark.meta, darkStyles: cur.a.dark.media,
    });
    const token = {};
    cur.frameToken = token;
    frame.onload = () => { if (cur && cur.frameToken === token) { measure(); testBackgrounds(); } };
    whenReady(frame, listenInside);
    frame.srcdoc = doc;
    updateNote();
  }

  // Calls back once a preview's page is there, without waiting for its pictures: one slow
  // image server would otherwise hold everything up. Call it before setting srcdoc.
  function whenReady(frame, then) {
    const old = frame.contentDocument;
    const timer = setInterval(() => {
      const doc = frame.contentDocument;
      if (!frame.isConnected) clearInterval(timer);
      else if (doc && doc !== old && doc.readyState !== 'loading') { clearInterval(timer); then(doc); }
    }, 25);
  }

  // Shortcuts, pasting and dropping also work while the pointer or focus is in a preview.
  function listenInside(doc) {
    doc.addEventListener('click', onLink);
    doc.addEventListener('keydown', onKey);
    doc.addEventListener('paste', onPaste);
    ['dragenter', 'dragover', 'drop'].forEach(t => doc.addEventListener(t, onDrag));
  }

  // Web addresses in a preview open in a new tab. Without https: the browser would look for a
  // link's address next to this page, so "#offer" jumps to its spot in the email and the rest
  // say why they don't lead anywhere.
  function onLink(e) {
    const a = e.target.closest && e.target.closest('a[href], area[href]');
    if (!a || e.defaultPrevented) return;
    const href = a.getAttribute('href').trim(), info = Refs.linkInfo(href), code = (info.problem || {}).code;
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) && code !== 'typo') return;
    e.preventDefault();
    let name = href.slice(1);
    try { name = decodeURIComponent(name); } catch (err) { /* keep */ }
    const doc = a.ownerDocument, spot = info.kind === 'anchor' && (doc.getElementById(name) || doc.getElementsByName(name)[0]);
    if (spot) { spot.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth' }); return; }
    toast(info.problem ? `This link won’t work: “${truncate(href, 60)}” ${info.problem.why}.`
      : info.kind === 'template' ? `This link is a template tag, ${truncate(href, 60)}. It’s filled in when the email is sent.`
        : info.kind === 'anchor' ? `This link jumps to “${truncate(name, 40)}”, but nothing in the email has that name.` : 'This link doesn’t go anywhere yet.');
  }

  function measure() {
    const frame = $('#frame');
    if (!cur || !frame || !frame.contentDocument || !cur.a.hasHtml) return;
    const imgs = Inspect.elementsOf.image(frame.contentDocument);
    cur.rt = {
      ready: true,
      seen: frame.getClientRects().length > 0,
      imagesOn: prefs.images,
      backgrounds: cur.a.backgrounds.map(b => ({ broken: b.scheme === 'cid' ? cur.files.find(b.src) < 0 : cur.bgLoads.get(b.src) === false })),
      images: imgs.map(img => {
        const r = img.getBoundingClientRect();
        return {
          broken: !!img.getAttribute('src') && img.complete && img.naturalWidth === 0,
          natural: img.naturalWidth ? { w: img.naturalWidth, h: img.naturalHeight } : null,
          shown: r.width ? { w: Math.round(r.width), h: Math.round(r.height) } : null,
        };
      }),
    };
    refreshChecks();
  }

  // A page can't tell whether a background image loaded, so each one is tried on its own.
  function testBackgrounds() {
    const msg = cur;
    if (!prefs.images) return;
    for (const { src, scheme } of msg.a.backgrounds) {
      if (!/^https?$/.test(scheme) || msg.bgLoads.has(src)) continue;
      msg.bgLoads.set(src, null);
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.onload = img.onerror = e => {
        msg.bgLoads.set(src, e.type === 'load');
        if (cur === msg && ![...msg.bgLoads.values()].includes(null)) measure();
      };
      img.src = src;
    }
  }

  function refreshChecks() {
    cur.checks = Inspect.buildChecks(cur.a, cur.p, cur.hi, cur.rt);
    const { s, issues } = counts();
    const pill = $('#insp-pill');
    if (pill) { pill.textContent = issues || '✓'; pill.className = 'pill ' + (s.error ? 'is-err' : s.warn ? 'is-warn' : 'is-ok'); }
    if (cur.rt && cur.rt.imagesOn) {
      const m = cur.rec.meta || {};
      if (!m.issues || m.issues.error !== s.error || m.issues.warn !== s.warn) {
        cur.rec.meta = Object.assign({}, m, { issues: { error: s.error, warn: s.warn } });
        persist(cur.rec);
        renderList();
      }
    }
    renderInspector();
  }

  function updateNote() {
    const note = $('#pv-note');
    if (!note || !cur) return;
    let t = '';
    if (prefs.scheme === 'dark' && !cur.a.dark.media) t = 'No dark-mode CSS in this email, so it looks the same. Try Inverted.';
    else if (prefs.scheme === 'invert') t = 'Approximation of automatic color inversion.';
    else if (!prefs.images) t = 'Images blocked: this is what people see before they allow images.';
    note.textContent = t;
  }

  function applyWidth() {
    const stage = $('#stage'), device = $('#device'), cap = $('#device-cap');
    if (!stage) return;
    const w = phone.matches ? 0 : prefs.width;
    stage.classList.toggle('fit', !w);
    device.style.width = w ? w + 'px' : '';
    device.style.maxWidth = w ? 'none' : '';
    cap.textContent = w ? `${w} px` : '';
    $('#handle').setAttribute('aria-valuenow', String(w || Math.round(device.getBoundingClientRect().width)));
    $$('[data-act="width"]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.w === prefs.width)));
  }

  function setWidth(w, quiet) {
    prefs.width = Math.max(0, Math.min(2400, w || 0));
    if (prefs.width && prefs.width < 240) prefs.width = 240;
    applyWidth();
    if (!quiet) { savePrefs(); requestAnimationFrame(measure); }
  }

  function startResize(e) {
    e.preventDefault();
    const handle = e.currentTarget, stage = $('#stage'), device = $('#device');
    handle.setPointerCapture(e.pointerId);
    const x0 = e.clientX, w0 = device.getBoundingClientRect().width;
    stage.classList.add('dragging');
    const move = ev => setWidth(Math.round(w0 + (ev.clientX - x0) * 2), true);
    const up = () => {
      handle.removeEventListener('pointermove', move);
      stage.classList.remove('dragging');
      savePrefs();
      measure();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up, { once: true });
    handle.addEventListener('pointercancel', up, { once: true });
  }

  /* ── Inspector (checks, links, images) ────────────────────────────── */

  function setInspector(on, remember) {
    const body = $('#pv-body'), insp = $('#insp'), btn = $('[data-act="toggle-insp"]');
    if (!body) return;
    body.classList.toggle('insp-off', !on);
    insp.hidden = !on;
    if (btn) btn.setAttribute('aria-expanded', String(on));
    if (remember) { prefs.insp = on; savePrefs(); }
  }

  function renderInspector() {
    const el = $('#insp');
    if (!el || !cur) return;
    const { a } = cur;
    const { s, issues } = counts();
    const tab = ['checks', 'links', 'images'].includes(prefs.itab) ? prefs.itab : 'checks';
    const itab = (id, label, n) => `<button class="tab" role="tab" data-act="itab" data-itab="${id}" aria-selected="${tab === id}">${label} <span class="n">${n}</span></button>`;
    const scroll = el.querySelector('.insp-body') ? el.querySelector('.insp-body').scrollTop : 0;
    el.innerHTML = `<div class="insp-head">
        <div class="insp-tabs" role="tablist">${itab('checks', 'Checks', issues || (s.info ? s.info : '✓'))}${itab('links', 'Links', a.links.length + a.outlook.links.filter(l => l.pair < 0).length)}${itab('images', 'Images', a.images.length + a.backgrounds.length)}</div>
        <button class="insp-close" data-act="toggle-insp" aria-label="Close the inspector" title="Close (I)">×</button>
      </div>
      <div class="insp-body">${tab === 'checks' ? checksHtml() : tab === 'links' ? linksHtml() : imagesHtml()}</div>`;
    const b = el.querySelector('.insp-body');
    if (b && cur.lastItab === tab) b.scrollTop = scroll;
    cur.lastItab = tab;
  }

  function checksHtml() {
    const s = Inspect.summarize(cur.checks);
    const order = { error: 0, warn: 1, info: 2 };
    const open = cur.checks.filter(c => c.level !== 'pass');
    const cats = [...new Set(open.map(c => c.cat))];
    const sum = ['error', 'warn', 'info', 'pass'].filter(l => s[l]).map(l => {
      const cls = { error: 'chip-err', warn: 'chip-warn', info: 'chip-info', pass: 'chip-ok' }[l];
      return `<span class="chip ${cls}">${s[l]} ${LEVEL_WORD[l][s[l] === 1 ? 0 : 1]}</span>`;
    }).join('');
    const row = c => {
      const inner = `<span class="lvl lvl-${c.level}" aria-label="${LEVEL_WORD[c.level][0]}">${ICON[c.level]}</span>
        <span><span class="check-title">${esc(c.title)}</span>${c.detail ? `<span class="check-detail">${esc(c.detail)}</span>` : ''}</span>`;
      return c.refs
        ? `<button class="check" data-act="show-refs" data-refs="${c.refs}">${inner}<span class="check-go">Show${c.refs.length > 1 ? ' ' + c.refs.length : ''}</span></button>`
        : `<div class="check">${inner}<span></span></div>`;
    };
    const groups = cats.map(cat => `<section class="cgroup"><h3>${esc(cat)}</h3>${open.filter(c => c.cat === cat).sort((x, y) => order[x.level] - order[y.level]).map(row).join('')}</section>`).join('');
    const passed = cur.checks.filter(c => c.level === 'pass');
    const pending = cur.a.hasHtml && !cur.rt ? '<div class="check"><span class="lvl lvl-info">' + ICON.info + '</span><span><span class="check-detail">Checking how images load…</span></span><span></span></div>' : '';
    return `<div class="summary">${sum}</div>
      ${open.length ? '' : '<div class="all-clear">Nothing to fix.</div>'}
      ${groups}${pending}
      ${passed.length ? `<details class="passed"${open.length ? '' : ' open'}><summary>Passed (${passed.length})</summary>${passed.map(row).join('')}</details>` : ''}`;
  }

  function linksHtml() {
    const { links, outlook, hasHtml } = cur.a;
    const only = outlook.links.filter(l => l.pair < 0);
    if (!links.length && !only.length) return `<div class="insp-empty">${hasHtml ? 'This email has no links.' : 'Links are listed for HTML emails.'}</div>`;
    const unique = new Set(links.map(l => l.href)).size, copies = outlook.links.length - only.length;
    const address = l => (l.host ? esc(l.href).replace(esc(l.host), `<b>${esc(l.host)}</b>`) : esc(l.href || '(empty)'));
    const chip = (text, cls, title) => `<span class="chip${cls ? ' chip-' + cls : ''}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`;
    const row = (l, ref, label, chips, extra) => `<li class="lrow"${ref ? ` data-act="pick-ref" data-ref="${ref}" tabindex="0"` : ''}>
          <div class="lrow-text">${label}</div>
          <div class="lrow-url">${address(l)}</div>
          ${l.problem ? `<div class="lrow-why">This address ${esc(l.problem.why)}.</div>` : ''}
          ${extra || ''}
          ${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}
          ${/^https?$/.test(l.kind) ? `<a class="row-open" href="${esc(l.href)}" target="_blank" rel="noopener noreferrer" title="Open link in a new tab" aria-label="Open link">${ICON.open}</a>` : ''}
        </li>`;
    const flags = l => [
      l.problem && chip('won’t work', 'err'),
      l.kind === 'http' && chip('http', 'warn'),
      (l.kind === 'empty' || l.kind === 'script') && chip('goes nowhere', 'err'),
      /^(mailto|tel|anchor)$/.test(l.kind) && chip(l.kind),
    ];
    const utm = l => l.utm.map(([k, v]) => chip(`${k}: ${truncate(v, 28)}`, '', 'utm_' + k));
    return `<div class="ilist-tools"><span>${links.length} link${links.length === 1 ? '' : 's'} · ${unique} unique${copies ? ` · ${copies} with an Outlook copy` : ''}</span><button class="btn" data-act="copy-links">Copy as CSV</button></div>
      <ol class="ilist">${links.map(l => {
        const mso = outlook.links.find(o => o.pair === l.i && o.differs);
        const chips = flags(l).concat([
          mso && chip('different in Outlook', 'warn'),
          l.merge && chip(cur.p.kind === 'html' ? 'template tag' : 'merge tag', cur.p.kind === 'html' ? 'info' : 'warn'),
          l.vague && chip('vague text', 'info'),
          l.noName && l.kind !== 'empty' && chip('no text', 'warn'),
          l.hidden === 'hidden' && chip('hidden'),
          l.hidden === 'some' && chip('not always shown', '', 'Hidden by default and shown by a media query, for example only on phones'),
        ], utm(l)).filter(Boolean);
        const label = l.text ? esc(l.text) : l.hasImage ? `<em>Image: ${l.imgAlt ? esc(l.imgAlt) : 'no alt text'}</em>` : '<em>No link text</em>';
        return row(l, 'link:' + l.i, label, chips, mso ? `<div class="lrow-mso"><b>In Outlook:</b> ${mso.differs === 'link' ? address(mso) : '“' + esc(mso.text) + '”'}</div>` : '');
      }).join('')}</ol>
      ${only.length ? `<h3 class="ilist-head">Only in Outlook</h3><p class="ilist-note">Outlook for Windows has its own code for these, so they don’t show in the preview.</p>
      <ol class="ilist">${only.map(l => row(l, '', l.text ? esc(l.text) : '<em>No link text</em>', flags(l).concat(utm(l)).filter(Boolean))).join('')}</ol>` : ''}`;
  }

  function thumbSrc(img) {
    if (img.scheme === 'cid' || img.scheme === 'relative') return cur.files.resolve(img.src);
    if (img.scheme === 'data') return /^data:image\//i.test(img.src) ? img.src : null;
    if (img.scheme === 'https' || img.scheme === 'http') return prefs.images ? img.src : null;
    return null;
  }

  function imagesHtml() {
    const { images: imgs, backgrounds: bgs, hasHtml } = cur.a;
    if (!imgs.length && !bgs.length) return `<div class="insp-empty">${hasHtml ? 'This email has no images.' : 'Images are listed for HTML emails.'}</div>`;
    const rt = cur.rt && cur.rt.imagesOn ? cur.rt : null;
    const pixels = imgs.filter(i => i.pixel).length;
    const row = (img, ref, title, chips) => {
      const thumb = thumbSrc(img);
      const src = img.scheme === 'data' ? 'data:' + esc(img.src.slice(5, img.src.indexOf(',') > 0 ? Math.min(img.src.indexOf(','), 40) : 40)) + '…' : esc(truncate(img.src, 140));
      if (img.scheme === 'data') chips.unshift('<span class="chip">data URI</span>');
      if (img.scheme === 'cid') chips.unshift('<span class="chip">embedded</span>');
      if (img.scheme === 'http') chips.unshift('<span class="chip chip-warn">http</span>');
      if (img.scheme === 'relative') chips.unshift(cur.p.bundle && thumb ? '<span class="chip">from the zip</span>' : `<span class="chip chip-err">${cur.p.bundle ? 'not in the zip' : 'relative path'}</span>`);
      return `<li class="irow"${ref ? ` data-act="pick-ref" data-ref="${ref}" tabindex="0"` : ''}>
          <div class="thumb">${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy">` : `<span>${img.scheme === 'none' ? 'no src' : img.scheme === 'relative' ? 'missing' : prefs.images ? 'remote' : 'blocked'}</span>`}</div>
          <div><div class="irow-alt">${title}</div><div class="irow-src">${src}</div>${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}</div>
        </li>`;
    };
    const failed = '<span class="chip chip-err">didn’t load</span>';
    return `<div class="ilist-tools"><span>${imgs.length} image${imgs.length === 1 ? '' : 's'}${pixels ? ` · ${pixels} tracking pixel${pixels === 1 ? '' : 's'}` : ''}${bgs.length ? ` · ${bgs.length} background${bgs.length === 1 ? '' : 's'}` : ''}</span></div>
      <ol class="ilist">${imgs.map(img => {
        const r = rt && rt.images[img.i];
        const chips = [];
        if (r && r.broken) chips.push(failed);
        if (img.pixel) chips.push('<span class="chip">tracking pixel</span>');
        if (r && r.shown) chips.push(`<span class="chip">shown ${r.shown.w}×${r.shown.h}</span>`);
        if (r && r.natural) chips.push(`<span class="chip${r.shown && r.shown.w > r.natural.w * 1.05 ? ' chip-info' : ''}">actual ${r.natural.w}×${r.natural.h}</span>`);
        if (!img.widthAttr && !img.pixel) chips.push('<span class="chip chip-info">no width attr</span>');
        if (img.link >= 0) chips.push('<span class="chip">linked</span>');
        const alt = img.alt === null ? '<span class="missing">No alt text</span>'
          : img.alt.trim() === '' ? '<span class="empty">alt="" (decorative)</span>' : esc(img.alt);
        return row(img, 'image:' + img.i, alt, chips);
      }).join('')}</ol>
      ${bgs.length ? `<h3 class="ilist-head">Backgrounds</h3><ol class="ilist">${bgs.map(b => {
        const chips = [];
        if (rt && rt.backgrounds[b.i].broken) chips.push(failed);
        if (b.where) chips.push(`<span class="chip">${esc(truncate(b.where, 40))}</span>`);
        if (b.outlook) chips.push(`<span class="chip">${b.from === 'outlook' ? 'only in Outlook' : 'also in Outlook'}</span>`);
        const name = b.scheme === 'data' || b.scheme === 'cid' ? '' : b.src.replace(/[?#].*$/, '').replace(/^.*\//, '');
        return row(b, b.el >= 0 ? 'bg:' + b.el : '', esc(name || 'Background image'), chips);
      }).join('')}</ol>` : ''}`;
  }

  // Finds an element in the preview from a ref like "link:3".
  function elementFor(ref) {
    const doc = $('#frame') && $('#frame').contentDocument;
    const [type, i] = ref.split(':');
    return doc && Inspect.elementsOf[type] ? Inspect.elementsOf[type](doc)[+i] : null;
  }

  function highlight(refs, scrollTo) {
    const doc = $('#frame') && $('#frame').contentDocument;
    if (!doc) return;
    doc.querySelectorAll('[data-mi-hl]').forEach(el => el.removeAttribute('data-mi-hl'));
    refs.forEach(r => { const el = elementFor(r); if (el) el.setAttribute('data-mi-hl', ''); });
    const el = scrollTo && elementFor(scrollTo);
    if (el) el.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
  }

  function showRefs(spec) {
    const refs = spec.split(',');
    cur.focus = { key: spec, n: cur.focus.key === spec ? (cur.focus.n + 1) % refs.length : 0 };
    if (cur.tab !== 'preview') showTab('preview');
    if (!wide.matches) setInspector(false, false);
    const target = refs[cur.focus.n], el = elementFor(target);
    highlight(refs, target);
    if (el && el.getClientRects().length === 0) toast('That element is hidden in this view.');
  }

  /* ── Source ───────────────────────────────────────────────────────── */

  function renderSource() {
    const pane = $('#pane-source');
    const html = cur.p.html || '';
    if (!html.trim()) {
      pane.innerHTML = `<div class="pane-scroll"><div class="empty-note">This message has no HTML part. See the Text tab.</div></div>`;
      return;
    }
    const big = html.length > 600000;
    const lines = big ? html.split('\n').map(esc) : Inspect.highlightHtml(html);
    pane.innerHTML = `<div class="pane-bar">
        <span class="pane-meta">HTML · ${Inspect.fmtSize(Inspect.utf8Length(html))} · ${lines.length.toLocaleString()} lines${big ? ' · highlighting off for large files' : ''}</span>
        <label class="check-tog"><input type="checkbox" id="wrap-toggle"${prefs.wrap ? ' checked' : ''}> Wrap</label>
        <button class="btn" data-act="copy-source">Copy</button>
        <button class="btn" data-act="download-html">${ICON.download}.html</button>
      </div>
      <div class="pane-scroll"><pre class="code${prefs.wrap ? ' wrap' : ''}" id="code"><code>${lines.map(l => `<span class="ln">${l}</span>`).join('')}</code></pre></div>`;
  }

  /* ── Text ─────────────────────────────────────────────────────────── */

  function renderText() {
    const pane = $('#pane-text');
    const p = cur.p;
    const has = !!(p.text || '').trim();
    const text = has ? p.text : (p.html ? Inspect.htmlToText(p.html, p.bundle && p.bundle.css) : '');
    cur.textView = text;
    const label = has ? `Plain-text part · ${Inspect.fmtSize(Inspect.utf8Length(p.text))}` : 'Made from the HTML';
    pane.innerHTML = `<div class="pane-bar"><span class="pane-meta">${label}</span>${text ? '<button class="btn" data-act="copy-text">Copy</button>' : ''}</div>
      <div class="pane-scroll">
        ${!has && p.kind !== 'html' && text ? '<div class="callout">This email has no plain-text part. Below is a text version made from the HTML, close to what a text-only reader would get.</div>' : ''}
        ${text ? `<pre class="plain">${esc(text)}</pre>` : '<div class="empty-note">No text in this message.</div>'}
      </div>`;
  }

  /* ── Headers ──────────────────────────────────────────────────────── */

  function renderHeaders() {
    const pane = $('#pane-headers');
    const p = cur.p, hi = cur.hi;
    if (!p.headers.length) {
      const why = p.kind === 'html' ? 'HTML files don’t have email headers.'
        : p.kind === 'msg' ? 'Outlook didn’t save internet headers for this message. That’s normal for drafts and sent items.'
          : 'This message has no headers.';
      pane.innerHTML = `<div class="pane-scroll"><div class="empty-note">${why}</div></div>`;
      return;
    }
    const authCards = ['spf', 'dkim', 'dmarc'].map(k => {
      const r = hi.auth[k];
      if (!r) return `<div class="auth-card meh"><b>${k.toUpperCase()}</b><span>Not recorded</span><small>No result in the headers</small></div>`;
      const cls = r.result === 'pass' ? 'ok' : /fail|permerror/.test(r.result) ? 'bad' : 'meh';
      return `<div class="auth-card ${cls}"><b>${k.toUpperCase()}</b><span>${esc(r.result)}</span>${r.detail ? `<small>${esc(truncate(r.detail, 90))}</small>` : ''}</div>`;
    }).join('');
    const hops = hi.hops.length ? `<section class="hsec"><h3>Delivery path</h3><div class="table-wrap"><table class="dtable">
        <thead><tr><th>#</th><th>From</th><th>By</th><th>With</th><th>Time</th><th>Delay</th></tr></thead>
        <tbody>${hi.hops.map((h, i) => `<tr><td class="num">${i + 1}</td><td class="v">${esc(h.from || '—')}${h.ip ? ` <span class="chip">${esc(h.ip)}</span>` : ''}</td><td class="v">${esc(h.by || '—')}</td><td class="num">${esc(h.with || '')}</td><td class="num">${h.date ? esc(new Date(h.date).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })) : ''}</td><td class="num">${h.delay == null ? '' : h.delay < 0 ? '<span title="Clocks disagree">—</span>' : fmtDelay(h.delay)}</td></tr>`).join('')}</tbody>
      </table></div></section>` : '';
    const key = ['Message-ID', 'Return-Path', 'Reply-To', 'List-Unsubscribe', 'List-Unsubscribe-Post', 'X-Mailer', 'User-Agent', 'MIME-Version']
      .map(n => p.headers.find(h => h.name.toLowerCase() === n.toLowerCase())).filter(Boolean);
    pane.innerHTML = `<div class="pane-bar"><span class="pane-meta">${p.headers.length} headers</span><button class="btn" data-act="copy-headers">Copy all</button></div>
      <div class="pane-scroll"><div class="doc">
        <section class="hsec"><h3>Authentication</h3><div class="auth">${authCards}</div></section>
        ${hops}
        ${key.length ? `<section class="hsec"><h3>Key headers</h3><div class="table-wrap"><table class="dtable"><tbody>${key.map(h => `<tr><td class="k">${esc(h.name)}</td><td class="v">${esc(h.value)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
        <section class="hsec"><h3>All headers <input class="hdr-filter" id="hdr-filter" type="search" placeholder="Filter" aria-label="Filter headers"></h3>
          <div class="table-wrap"><table class="dtable" id="all-headers"><tbody>${p.headers.map(h => `<tr><td class="k">${esc(h.name)}</td><td class="v">${esc(h.value)}</td></tr>`).join('')}</tbody></table></div>
        </section>
      </div></div>`;
  }

  function fmtDelay(s) {
    if (s < 60) return s + ' s';
    if (s < 3600) return Math.round(s / 60) + ' min';
    return (s / 3600).toFixed(1) + ' h';
  }

  /* ── Attachments ──────────────────────────────────────────────────── */

  function renderFiles() {
    const pane = $('#pane-files');
    const atts = cur.p.attachments, b = cur.p.bundle;
    const missing = b && b.missing.length
      ? `<div class="callout callout-err"><b>Missing from the zip:</b> ${b.missing.map(m => `<code>${esc(m.ref)}</code>${m.from !== b.entry ? ` <span class="muted">(in ${esc(m.from)})</span>` : ''}`).join(', ')}</div>` : '';
    if (!atts.length) { pane.innerHTML = `<div class="pane-scroll">${missing}<div class="empty-note">${b ? 'The zip has no other files.' : 'No attachments.'}</div></div>`; return; }
    pane.innerHTML = `<div class="pane-scroll">${missing}<ul class="files">${atts.map((att, i) => {
      const type = Assets.mimeOf(att);
      const ext = (/\.([a-z0-9]{1,5})$/i.exec(att.name) || [])[1] || (att.isMessage ? 'msg' : 'file');
      const isImg = /^image\//.test(type) && att.data;
      const canOpenAsEmail = att.isMessage || /\.(eml|msg|oft|html?|mht|mhtml|zip)$/i.test(att.name);
      const chips = [];
      if (b) chips.push(cur.refs[i] ? '<span class="chip chip-ok">used</span>' : '<span class="chip">not used</span>');
      else if (cur.refs[i]) chips.push('<span class="chip chip-ok">shown in body</span>');
      else if (att.inline) chips.push('<span class="chip">inline</span>');
      if (att.isMessage) chips.push('<span class="chip chip-info">email</span>');
      return `<li class="file">
        <div class="thumb">${isImg ? `<img src="${esc(cur.files.url(i, true))}" alt="">` : `<span class="file-ext">${esc(ext)}</span>`}</div>
        <div>
          <div class="file-name">${esc(att.name)}</div>
          <div class="file-meta">${esc(type)}${att.data ? ' · ' + Inspect.fmtSize(att.size) : ''}${att.contentId ? ' · cid:' + esc(truncate(att.contentId, 36)) : ''}</div>
          ${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}
          <div class="file-acts">
            ${att.data ? `<button class="btn" data-act="download-att" data-i="${i}">${ICON.download}Save</button>` : ''}
            ${canOpenAsEmail ? `<button class="btn" data-act="open-att" data-i="${i}">Open in inbox</button>` : ''}
            ${type === 'application/pdf' && att.data ? `<a class="btn" href="${esc(cur.files.url(i))}" target="_blank" rel="noopener">${ICON.open}View</a>` : ''}
          </div>
        </div>
      </li>`;
    }).join('')}</ul></div>`;
  }

  function openAttachment(i) {
    const att = cur.p.attachments[i];
    if (!att) return;
    try {
      let rec;
      if (att.message) {
        lastAdded = Math.max(Date.now(), lastAdded + 1);
        rec = { id: newId(), name: att.name, type: cur.rec.type, raw: cur.rec.raw, path: (cur.rec.path || []).concat(i), pv: PV, added: lastAdded, size: 0 };
        rec.parsed = parseRecord(rec);
        rec.meta = computeMeta(rec.parsed);
        emails.unshift(rec);
        persist(rec);
      } else if (cur.p.bundle && /\.html?$/i.test(att.path)) {
        // Another page in the same zip: open it with the zip's files.
        rec = addBytes(cur.rec.raw, cur.rec.name, { entry: att.path });
      } else if (att.data) {
        rec = addAny(att.data.slice().buffer, att.name.slice(att.name.lastIndexOf('/') + 1)).added[0];
        if (!rec) throw new Error('there’s nothing readable in it.');
      } else return;
      renderList();
      open(rec.id);
      toast(`Opened ${att.name}`);
    } catch (err) {
      toast(`Couldn’t open ${att.name}: ${err.message}`, { error: true });
    }
  }

  /* ── Small helpers ────────────────────────────────────────────────── */

  function download(name, data, type) {
    const url = URL.createObjectURL(new Blob([data], { type: type || 'application/octet-stream' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async function copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      toast(`Copied ${what}`);
    } catch (e) {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      ta.remove();
      toast(ok ? `Copied ${what}` : 'Copying isn’t allowed here. Select the text and copy it instead.', { error: !ok });
    }
  }

  function linksCsv() {
    const cell = v => (/[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const { links, outlook } = cur.a;
    const flags = l => [l.problem && 'won’t work: ' + l.problem.why, l.kind === 'http' && 'http', (l.kind === 'empty' || l.kind === 'script') && 'goes nowhere',
      l.merge && 'template tag', l.vague && 'vague text'];
    const rows = links.map(l => {
      const o = outlook.links.find(x => x.pair === l.i && x.differs === 'link');
      return [l.text || (l.hasImage ? 'Image: ' + l.imgAlt : ''), l.href, l.host, flags(l).concat(o ? 'in Outlook: ' + o.href : '')];
    }).concat(outlook.links.filter(l => l.pair < 0).map(l => [l.text, l.href, l.host, ['only in Outlook'].concat(flags(l))]));
    return ['Text,URL,Host,Flags'].concat(rows.map(r => r.map(c => cell(Array.isArray(c) ? c.filter(Boolean).join('; ') : c)).join(','))).join('\n');
  }

  let toastTimer;
  function toast(msg, opts) {
    opts = opts || {};
    const el = $('#toast');
    el.className = 'toast show' + (opts.error ? ' toast-err' : '');
    el.dataset.action = opts.action || '';
    el.innerHTML = `<span>${esc(msg)}</span>` + (opts.action ? `<button type="button">${esc(opts.action)}</button>` : '');
    const hide = () => el.classList.remove('show');
    if (opts.action) el.querySelector('button').onclick = () => { hide(); opts.onAction(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hide, opts.action ? 9000 : opts.error ? Math.max(5000, msg.length * 70) : 2800);
  }

  let busyEl = null;
  function busy(on) {
    if (on && !busyEl) { busyEl = Object.assign(document.createElement('div'), { className: 'busy' }); document.body.appendChild(busyEl); }
    else if (!on && busyEl) { busyEl.remove(); busyEl = null; }
  }

  function isTyping(t) {
    return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.nodeName)) && t.type !== 'checkbox';
  }

  function cycleTheme() {
    const root = document.documentElement;
    const now = root.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = now === 'dark' ? 'light' : 'dark';
    root.setAttribute('data-theme', next);
    try { localStorage.setItem('mi-theme', next); } catch (e) { /* ignore */ }
  }

  let clearArmed = null;
  function armClear(btn) {
    if (clearArmed) {
      clearTimeout(clearArmed);
      clearArmed = null;
      btn.classList.remove('armed');
      btn.textContent = 'Clear all';
      remove(emails.map(e => e.id));
      return;
    }
    btn.classList.add('armed');
    btn.textContent = `Delete all ${emails.length}?`;
    clearArmed = setTimeout(() => { clearArmed = null; btn.classList.remove('armed'); btn.textContent = 'Clear all'; }, 3500);
  }

  /* ── Events ───────────────────────────────────────────────────────── */

  const fileInput = $('#file-input');
  fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
  fileInput.addEventListener('cancel', () => { compareWith = null; });

  // A folder chosen with the picker: one zip per top-level folder.
  const folderInput = $('#folder-input');
  folderInput.addEventListener('change', async () => {
    const groups = new Map();
    for (const file of folderInput.files) {
      const rel = file.webkitRelativePath || file.name;
      const top = rel.includes('/') ? rel.slice(0, rel.indexOf('/')) : 'Folder';
      if (!groups.has(top)) groups.set(top, []);
      groups.get(top).push({ path: rel.slice(rel.indexOf('/') + 1), file });
    }
    folderInput.value = '';
    busy(true);
    const zips = [];
    try { for (const [top, list] of groups) zips.push(await folderToZip(top, list)); }
    catch (err) { busy(false); toast(`Couldn’t read the folder: ${err.message}`, { error: true }); return; }
    busy(false);
    addFiles(zips);
  });

  document.addEventListener('click', e => {
    const item = e.target.closest('.item');
    const actEl = e.target.closest('[data-act]');
    const tabEl = e.target.closest('.tabs [data-tab]');
    if (tabEl) { showTab(tabEl.dataset.tab); return; }
    if (item && !actEl) { open(item.dataset.id); return; }
    if (!actEl) return;
    const act = actEl.dataset.act;
    switch (act) {
      case 'pick': compareWith = null; fileInput.click(); break;
      case 'pick-folder': folderInput.click(); break;
      case 'sample': { const rec = addSample(); renderList(); open(rec.id); break; }
      case 'delete': e.stopPropagation(); remove([actEl.dataset.id]); break;
      case 'delete-current': if (cur) remove([cur.rec.id]); break;
      case 'clear': armClear(actEl); break;
      case 'back': setView('list'); break;
      case 'theme': cycleTheme(); break;
      case 'help': $('#help').showModal(); break;
      case 'help-close': $('#help').close(); break;
      case 'toggle-sidebar':
        prefs[comparing ? 'cmpSidebar' : 'sidebar'] = app.classList.contains('sb-off');
        makeRoom(comparing);
        savePrefs();
        break;
      case 'width': setWidth(+actEl.dataset.w); break;
      case 'scheme':
        prefs.scheme = actEl.dataset.s;
        savePrefs();
        $$('[data-act="scheme"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.s === prefs.scheme)));
        renderFrame();
        break;
      case 'images': toggleImages(); break;
      case 'toggle-insp': {
        const on = $('#insp').hidden;
        setInspector(on, wide.matches);
        break;
      }
      case 'itab': prefs.itab = actEl.dataset.itab; savePrefs(); renderInspector(); break;
      case 'show-refs': showRefs(actEl.dataset.refs); break;
      case 'pick-ref': {
        if (e.target.closest('a')) break;
        $$('.lrow.on, .irow.on').forEach(el => el.classList.remove('on'));
        actEl.classList.add('on');
        showRefs(actEl.dataset.ref);
        break;
      }
      case 'more-addr': {
        const extra = JSON.parse(actEl.dataset.hidden || '[]');
        actEl.insertAdjacentHTML('beforebegin', addrHtml(extra, 0));
        actEl.remove();
        break;
      }
      case 'download-original': {
        const rec = cur.rec;
        if (rec.path && rec.path.length) toast('This message came from inside another email. Save that email instead.');
        else download(rec.name, rec.raw);
        break;
      }
      case 'download-html': download(cur.rec.name.replace(/\.[^.]+$/, '') + '.html', cur.p.html, 'text/html'); break;
      case 'copy-source': copy(cur.p.html, 'the HTML'); break;
      case 'copy-text': copy(cur.textView || '', 'the text'); break;
      case 'copy-headers': copy(cur.p.headers.map(h => `${h.name}: ${h.value}`).join('\n'), 'the headers'); break;
      case 'copy-links':
        copy(linksCsv(), 'the links as CSV');
        break;
      case 'download-att': { const att = cur.p.attachments[+actEl.dataset.i]; download(att.name.slice(att.name.lastIndexOf('/') + 1), att.data); break; }
      case 'open-att': openAttachment(+actEl.dataset.i); break;
      default: break;
    }
  });

  // Hovering a row in the inspector outlines that element in the preview.
  document.addEventListener('mouseover', e => {
    const row = e.target.closest('[data-act="pick-ref"]');
    if (!row || !cur || row === cur.hoverRow) return;
    cur.hoverRow = row;
    highlight([row.dataset.ref]);
  });
  document.addEventListener('mouseout', e => {
    if (!cur || !cur.hoverRow) return;
    if (e.relatedTarget && cur.hoverRow.contains(e.relatedTarget)) return;
    if (e.target.closest('[data-act="pick-ref"]') === cur.hoverRow) {
      cur.hoverRow = null;
      const on = $('.lrow.on, .irow.on');
      highlight(on ? [on.dataset.ref] : []);
    }
  });

  document.addEventListener('change', e => {
    if (e.target.id === 'wrap-toggle') {
      prefs.wrap = e.target.checked;
      savePrefs();
      $('#code').classList.toggle('wrap', prefs.wrap);
    }
  });

  document.addEventListener('input', e => {
    if (e.target.id === 'search') { query = e.target.value; renderList(); }
    if (e.target.id === 'hdr-filter') {
      const q = e.target.value.trim().toLowerCase();
      $$('#all-headers tr').forEach(tr => { tr.hidden = !!q && !tr.textContent.toLowerCase().includes(q); });
    }
  });

  main.addEventListener('keydown', e => {
    const tab = e.target.closest && e.target.closest('.tabs [data-tab]');
    if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const i = TABS.indexOf(tab.dataset.tab);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length;
    showTab(TABS[n]);
    $('#tab-' + TABS[n]).focus();
  });

  listEl.addEventListener('keydown', e => {
    const item = e.target.closest('.item');
    if (!item) return;
    if (e.target === item && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(item.dataset.id); }
  });

  function onKey(e) {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (isTyping(t)) {
      if (e.key === 'Escape' && t.id === 'search') { t.value = ''; query = ''; renderList(); t.blur(); }
      return;
    }
    if ($('#help').open) return;
    const inList = t && t.closest && t.closest('#list');
    const k = e.key;
    if (k === 'j' || (k === 'ArrowDown' && inList)) { e.preventDefault(); moveSelection(1); }
    else if (k === 'k' || (k === 'ArrowUp' && inList)) { e.preventDefault(); moveSelection(-1); }
    else if (k === '/') { e.preventDefault(); if (phone.matches) setView('list'); $('#search').focus(); }
    else if (k === '?') { $('#help').showModal(); }
    else if (!cur) return;
    else if (/^[1-6]$/.test(k)) showTab(TABS[+k - 1]);
    else if (cur.tab === 'compare' && compareView.key(k)) e.preventDefault();
    else if (k === 'i') { if (cur.tab !== 'preview') showTab('preview'); setInspector($('#insp').hidden, wide.matches); }
    else if (k === 'b') toggleImages();
    else if (cur.tab !== 'preview' && /^[dw]$/.test(k)) return; // these change the preview
    else if (k === 'd') { prefs.scheme = SCHEMES[(SCHEMES.indexOf(prefs.scheme) + 1) % SCHEMES.length]; savePrefs(); $$('[data-act="scheme"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.s === prefs.scheme))); renderFrame(); }
    else if (k === 'w') { setWidth(WIDTHS[(WIDTHS.indexOf(prefs.width) + 1) % WIDTHS.length]); }
    else if (k === 'Delete' || (k === 'Backspace' && inList)) { e.preventDefault(); remove([cur.rec.id]); }
    else if (k === 'Escape') { if (!wide.matches && !$('#insp').hidden) setInspector(false, false); else if (phone.matches) setView('list'); }
  }
  document.addEventListener('keydown', onKey);

  function onPaste(e) {
    if (isTyping(e.target) || !e.clipboardData) return;
    const files = [...(e.clipboardData.files || [])];
    if (files.length) { e.preventDefault(); addFiles(files); return; }
    const text = e.clipboardData.getData('text/plain') || '';
    const html = e.clipboardData.getData('text/html') || '';
    e.preventDefault();
    if ((text.trim() && addPasted(text)) || (html.trim() && addPasted(html))) return;
    toast('Paste the raw email source or HTML code to inspect it.', { error: true });
  }
  document.addEventListener('paste', onPaste);

  // Drag and drop anywhere, including over the preview.
  let dragDepth = 0;
  const overlay = $('#drop-overlay');
  const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  function onDrag(e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.type === 'dragenter') { dragDepth++; overlay.hidden = false; }
    if (e.type === 'dragleave') { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) overlay.hidden = true; }
    if (e.type === 'drop') { dragDepth = 0; overlay.hidden = true; addDropped(e.dataTransfer); }
  }
  ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(t => window.addEventListener(t, onDrag));

  phone.addEventListener('change', () => { if (cur) { applyWidth(); } if (!phone.matches) app.dataset.view = 'detail'; });
  wide.addEventListener('change', () => { if (cur) setInspector(wide.matches ? prefs.insp : false, false); });

  let compareWith = null; // the email a file is being chosen for, to compare the two
  const compareView = CompareView.create({
    emails: () => emails, prefs, savePrefs, toast, copy, whenReady, listenInside, fileLabel, shortDate, reduceMotion, toggleImages,
    reopen: () => showTab('compare'),
    addVersion() { compareWith = activeId; fileInput.click(); },
    isFirstSample: rec => !!rec.sample && rec.name === MailSample.rounds[0].name,
    addSampleVersion() { const first = cur.rec; compare(addSample(1), first); },
  });

  /* ── Boot ─────────────────────────────────────────────────────────── */

  async function boot() {
    app.classList.toggle('sb-off', !prefs.sidebar);
    let recs = [];
    try { recs = await DB.all(); } catch (e) { storageWarned = true; toast('This browser isn’t letting the page save, so emails will be gone after a reload.', { error: true }); }
    for (const rec of recs) {
      if (rec.pv === PV && rec.parsed && rec.meta) continue;
      // Version 1 stored the file extension as the type; detect it from the bytes instead.
      if (!rec.path && rec.raw) {
        try { const u8 = new Uint8Array(rec.raw); rec.type = Mime.sniff(/\.emlx$/i.test(rec.name) ? stripEmlx(u8) : u8, rec.name || ''); } catch (e) { /* keep */ }
      }
      try { rec.parsed = parseRecord(rec); } catch (err) { rec.parsed = errorMessage(rec, err); }
      try { rec.meta = computeMeta(rec.parsed); } catch (err) { rec.meta = { snippet: '', issues: { error: 0, warn: 0 }, files: 0 }; }
      rec.pv = PV;
      rec.size = rec.size || (rec.raw ? rec.raw.byteLength : 0);
      persist(rec);
    }
    emails = recs.sort((a, b) => b.added - a.added);
    let seen = false;
    try { seen = localStorage.getItem('mi-sample-shown') === '1'; } catch (e) { seen = false; }
    if (!emails.length && !seen) addSample();
    renderList();
    const last = prefs.last && emails.find(e => e.id === prefs.last);
    if (emails.length && !phone.matches) open((last || emails[0]).id);
    else { renderWelcome(); setView(emails.length ? 'list' : 'detail'); }
  }

  boot();
})();
