/*
 * Mail Inspector — the Compare tab: two versions of an email next to each other,
 * with every change marked in both and listed beside them.
 * What changed is worked out in compare.js.
 */
(function (root) {
  'use strict';

  const esc = Inspect.escHtml;
  const SIDES = ['before', 'after'];
  const MORE = ['Plain-text version', 'Layout and style']; // folded away, and not counted as changes
  const CHEVRON = ['M8.5 2 4 6.5 8.5 11', 'M4.5 2 9 6.5 4.5 11'].map(d => `<svg width="13" height="13" viewBox="0 0 13 13" fill="none" stroke="currentColor" stroke-width="2"><path d="${d}"/></svg>`);
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const count = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

  // Color is never the only sign: removed words are struck out, new ones underlined.
  const MARK_CSS = `
    mi-mark, [data-mi-card] { cursor: pointer; }
    [data-mi-marks] mi-mark[data-mi="del"] { background: rgba(214,57,34,.2) !important; text-decoration: line-through #C7321F calc(var(--mi-w) * .8) !important; }
    [data-mi-marks] mi-mark[data-mi="add"] { background: rgba(24,140,76,.22) !important; text-decoration: underline #178A4B calc(var(--mi-w) * .9) !important; text-underline-offset: .16em !important; }
    [data-mi-marks] mi-mark[data-mi="mov"] { background: rgba(60,110,220,.15) !important; text-decoration: underline dotted #3C6EDC var(--mi-w) !important; text-underline-offset: .16em !important; }
    [data-mi-marks] mi-mark[data-mi="fmt"] { background: rgba(232,150,20,.24) !important; outline: calc(var(--mi-w) * .7) dashed #C27400 !important; }
    [data-mi-marks] [data-mi-card][data-mi]:not(mi-mark) { outline: var(--mi-w) dashed #C27400 !important; outline-offset: var(--mi-w) !important; }
    [data-mi-marks] [data-mi="add"][data-mi-card]:not(mi-mark) { outline: calc(var(--mi-w) * 1.4) solid #178A4B !important; }
    [data-mi-marks] [data-mi="del"][data-mi-card]:not(mi-mark) { outline: calc(var(--mi-w) * 1.4) solid #C7321F !important; }
    [data-mi-on][data-mi-on][data-mi-on][data-mi-on] { outline: calc(var(--mi-w) * 1.6) solid #DD614C !important; outline-offset: var(--mi-w) !important; box-shadow: 0 0 0 calc(var(--mi-w) * 4) rgba(221,97,76,.3) !important; }
    html { --mi-w: 2px; }`;

  /* ── Marking changes inside a preview ───────────────────────────────── */

  // Wraps the given words ([block, word] pairs) of a document in <mi-mark>.
  // jobs: [{ words, card, place, kind }]
  function markWords(blocks, jobs) {
    const byNode = new Map();
    for (const { words, card, place, kind } of jobs) {
      for (let i = 0; i < words.length;) {
        const [b, k] = words[i];
        let last = k;
        for (i++; i < words.length && words[i][0] === b && words[i][1] === last + 1; i++) last++;
        const bl = blocks[b];
        for (let c = bl.words[k].from; c < bl.words[last].to; c++) {
          const node = bl.nodes[c];
          if (node.nodeType !== 3) continue;
          if (!byNode.has(node)) byNode.set(node, []);
          const spans = byNode.get(node), open = spans[spans.length - 1], at = bl.offsets[c];
          if (open && open.card === card && open.place === place && open.run === i) open.to = at + 1;
          else spans.push({ from: at, to: at + 1, card, place, kind, run: i });
        }
      }
    }
    // From the end of each piece of text to its start, so earlier positions stay right.
    byNode.forEach((spans, node) => spans.sort((x, y) => y.from - x.from).forEach(({ from, to, card, place, kind }) => {
      const piece = from ? node.splitText(from) : node;
      if (to - from < piece.length) piece.splitText(to - from);
      const m = node.ownerDocument.createElement('mi-mark');
      m.setAttribute('data-mi', kind);
      m.setAttribute('data-mi-card', card);
      m.setAttribute('data-mi-place', place);
      piece.replaceWith(m);
      m.appendChild(piece);
    }));
  }

  /* ── The view ───────────────────────────────────────────────────────── */

  // app: what app.js lends this view (see where it calls create).
  function create(app) {
    const { prefs } = app;
    prefs.cmp = Object.assign({ show: 'both', width: '', marks: true }, prefs.cmp);
    const partners = new Map(); // email id → { id, swap }: what it was last compared with
    let v = null;               // the comparison on screen

    const nameOf = (rec, twin) => app.fileLabel(rec) + (twin && app.fileLabel(twin) === app.fileLabel(rec) ? ` (added ${app.shortDate(rec.added)})` : '');

    /* Loading */

    function loadSide(rec, cur, key) {
      const p = rec.parsed, mine = rec === cur.rec;
      const a = mine ? cur.a : Inspect.analyze(p);
      const files = mine ? cur.files : Assets.of(p);
      const file = src => {
        const i = files.find(src), f = p.attachments[i];
        return f ? { data: f.data, name: f.name, index: i } : null;
      };
      const checks = Inspect.buildChecks(a, p, Inspect.headerInfo(p.headers || []), null);
      return { key, rec, p, a, files, borrowed: mine, is: Compare.read(p, a, checks, file, u8 => u8.length + ':' + Zip.crc32(u8)) };
    }

    // Fills the tab for the open email. False if there's nothing to compare it with yet.
    function show(pane, cur) {
      const all = app.emails(), saved = partners.get(cur.rec.id);
      const chosen = saved && all.find(r => r.id === saved.id), swap = !!chosen && !!saved.swap;
      const other = chosen || Compare.partner(cur.rec, all);
      if (other && v && v.cur === cur && v.other === other && v.swap === swap && v.images === prefs.images) { fillPicker(); resize(); return true; }
      close();
      pane.onclick = onClick;
      pane.onchange = onChange;
      if (!other) { v = { pane, cur, other: null }; renderChooser(); return false; }
      let pair = [cur.rec, other].sort(Compare.order);
      if (swap) pair = pair.reverse();
      v = { pane, cur, other, swap, images: prefs.images, at: -1, step: 0, peek: '', driver: null, quiet: 0, anchors: null };
      v.before = loadSide(pair[0], cur, 'before');
      v.after = loadSide(pair[1], cur, 'after');
      v.d = Compare.diff(v.before.is, v.after.is);
      v.cards = cardsOf(v.d);
      render();
      return true;
    }

    function close() {
      if (!v) return;
      if (v.watch) v.watch.disconnect();
      if (v.other) SIDES.forEach(k => { if (v[k] && !v[k].borrowed) v[k].files.free(); });
      v = null;
    }

    /* Choosing the other version */

    const optionText = r => cut(`${app.fileLabel(r)}${r.parsed.subject && !r.name.startsWith(r.parsed.subject) ? ' · ' + r.parsed.subject : ''}`, 80);

    function fillPicker() {
      const sel = v.pane.querySelector('#cv-with');
      if (!sel) return;
      const all = app.emails().filter(r => r.id !== v.cur.rec.id), likely = Compare.versions(v.cur.rec, all).reverse();
      const opt = r => `<option value="${esc(r.id)}"${v.other === r ? ' selected' : ''}>${esc(optionText(r))}${all.some(x => x !== r && app.fileLabel(x) === app.fileLabel(r)) ? ` (added ${esc(app.shortDate(r.added))})` : ''}</option>`;
      const rest = all.filter(r => !likely.includes(r));
      sel.innerHTML = (likely.length ? `<optgroup label="Likely versions">${likely.map(opt).join('')}</optgroup>` : '') +
        (rest.length ? `<optgroup label="Other emails">${rest.map(opt).join('')}</optgroup>` : '') + '<option value="+">Add a file…</option>';
    }

    function renderChooser() {
      const { cur, pane } = v;
      const all = app.emails().filter(r => r.id !== cur.rec.id);
      pane.innerHTML = `<div class="pane-scroll"><div class="cv-choose">
        <h2>Compare two versions</h2>
        <p>Pick the other version of this email and you’ll see both next to each other, with every changed word, link and image marked.</p>
        <div class="cv-choose-acts">
          <button class="btn btn-primary" data-cv="add">Add the other version</button>
          ${app.isFirstSample(cur.rec) ? '<button class="btn" data-cv="sample">Try it with round 2 of the sample</button>' : ''}
        </div>
        ${all.length ? `<h3>Or pick one from the inbox</h3><ul class="cv-picks">${all.slice(0, 30).map(r => `<li><button data-cv="pick" data-id="${esc(r.id)}">
          <b>${esc(r.parsed.subject || r.name)}</b><span>${esc(app.fileLabel(r))} · ${esc(app.shortDate(r.parsed.date || r.added))}</span></button></li>`).join('')}</ul>` : ''}
      </div></div>`;
    }

    function pick(id) {
      partners.set(v.cur.rec.id, { id });
      app.reopen();
    }

    /* Everything that changed, as a flat list of cards */

    // Each card: { group, html, kind, places }. A place is where it can be seen, as { before, after }:
    // each { words: [[block, word], …], ref } or null. ref names an element: "link:3", "body".
    function cardsOf(d) {
      const cards = [], taken = { before: new Set(), after: new Set() };
      const add = (group, html, more) => cards.push(Object.assign({ group, html, kind: 'chg', places: [] }, more));
      // A word gets one mark, so one that's new and bold belongs to the text card.
      const free = (key, words) => words.filter(w => { const id = w.join(' '), is = !taken[key].has(id); taken[key].add(id); return is; });
      const inText = (before, after, x, y) => ({ before: { words: free('before', before), ref: x }, after: { words: free('after', after), ref: y } });
      const at = x => (x && x.ref ? { words: [], ref: x.ref } : null);
      const placesOf = items => items.map(i => ({ before: at(i.before), after: at(i.after) })).filter(p => p.before || p.after);
      const kind = c => ({ added: 'add', removed: 'del', moved: 'mov', shown: c.to === 'hidden' ? 'del' : c.from === 'hidden' ? 'add' : 'fmt' }[c.type] || 'chg');
      d.inbox.forEach(x => add('Inbox preview', `<span class="cv-key">${esc(x.label)}</span>${lines(x.lines)}`));
      d.text.forEach(c => add('Text', tag(c) + lines(c.lines, 4) + (c.hidden ? `<span class="chips"><span class="chip">${c.hidden === 'hidden' ? 'hidden text' : 'not always shown'}</span></span>` : ''),
        { kind: kind(c), places: [inText(c.before, c.after)] }));
      d.looks.forEach(c => add('Formatting', lookHtml(c), { kind: 'fmt', places: c.places.map(p => inText(p.before, p.after, v.before.is.elements[p.elA].ref, v.after.is.elements[p.elB].ref)) }));
      d.links.forEach(c => add('Links', linkHtml(c), { kind: kind(c), places: placesOf(c.items) }));
      d.pictures.forEach(c => { add('Images', '', { kind: kind(c), places: placesOf(c.items), picture: c }); });
      d.attached.forEach(f => add(d.zip ? 'Other files' : 'Attachments', `${tag(f)}<span class="cv-title">${esc(f.name)}</span>${f.type === 'changed' ? '<span class="cv-note">The file is different.</span>' : ''}`));
      d.plain.forEach(c => add('Plain-text version', tag(c) + lines(c.lines, 4)));
      d.styles.slice(0, 120).forEach(c => add('Layout and style', styleHtml(c), c.kind === 'rule'
        ? { selector: { before: c.items[0].before && c.items[0].before.selector, after: c.items[0].after && c.items[0].after.selector } } : { places: placesOf(c.items) }));
      return cards;
    }

    const tag = c => (c.type === 'changed' ? '' : `<span class="cv-tag cv-${c.type}">${{ added: 'Added', removed: 'Removed', moved: 'Moved' }[c.type] || Compare.shownText(c.from, c.to)}</span>`);

    function lines(list, max) {
      const shown = max && list.length > max + 1 ? list.slice(0, max) : list;
      const one = parts => parts.map(p => {
        const [, lead, text] = /^(\s*)([\s\S]*)$/.exec(cut(p.text, 600));
        return lead + (p.op === '-' ? `<del>${esc(text)}</del>` : p.op === '+' ? `<ins>${esc(text)}</ins>` : p.op === '…' ? `<i>${esc(text)}</i>` : esc(text));
      }).join('');
      return shown.map(l => `<span class="cv-line">${one(l)}</span>`).join('') +
        (shown.length < list.length ? `<span class="cv-note">and ${list.length - shown.length} more lines</span>` : '');
    }

    // Two addresses or values, with only the part in the middle that differs marked.
    function fromTo(from, to) {
      if (from == null) return `<ins>${esc(cut(to || '(empty)', 300))}</ins>`;
      if (to == null) return `<del>${esc(cut(from || '(empty)', 300))}</del>`;
      const edge = /[/\-_.=&?+%\s]/;
      let i = 0, j = 0;
      while (i < from.length && i < to.length && from[i] === to[i]) i++;
      while (i > 0 && !edge.test(from[i - 1])) i--;
      while (j < from.length - i && j < to.length - i && from[from.length - 1 - j] === to[to.length - 1 - j]) j++;
      while (j > 0 && !edge.test(from[from.length - j])) j--;
      if (from.length < 24 && to.length < 24) i = j = 0; // short values read better whole
      const head = from.slice(0, i), tail = j ? from.slice(-j) : '';
      const x = from.slice(i, from.length - j), y = to.slice(i, to.length - j);
      return esc(head.length > 60 ? '…' + head.slice(-50) : head) + (x || !y ? `<del>${esc(cut(x || '(empty)', 300))}</del> ` : '') +
        (y || !x ? `<ins>${esc(cut(y || '(empty)', 300))}</ins>` : '') + esc(cut(tail, 60));
    }

    function lookHtml(c) {
      const names = [...new Set(c.places.map(p => p.label))], n = c.places.length;
      const say = (lead, list, t) => (list.length ? `${lead}<${t}>${esc(list.join(', '))}</${t}>` : '');
      return `<span class="cv-title">“${esc(cut(names[0], 90))}”${n > 1 ? ` <small>and ${n - 1} more</small>` : ''}</span>
        ${names.length > 1 ? `<span class="cv-note">${names.slice(1, 5).map(s => `“${esc(cut(s, 40))}”`).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}</span>` : ''}
        <span class="cv-part">${c.from.length && c.to.length ? say('', c.from, 'del') + ' ' + say('', c.to, 'ins') : say('no longer ', c.from, 'del') + say('now ', c.to, 'ins')}</span>`;
    }

    function linkHtml(c) {
      const first = c.items[0], l = first.after || first.before;
      const name = x => (x.label ? (x.image ? 'Image: ' : '') + x.label : 'Link without text');
      const mso = l.outlook ? '<span class="chips"><span class="chip">only in Outlook</span></span>' : '';
      if (c.type !== 'changed') return `${tag(c)}<span class="cv-title">${esc(cut(name(l), 90))}</span><span class="cv-part">${esc(cut(l.href, 200))}</span>${mso}`;
      const names = [...new Set(c.items.map(i => name(i.after)))];
      const title = c.items.length === 1 ? cut(names[0], 90) : `${c.items.length} links`;
      const who = c.items.length > 1 ? `<span class="cv-note">${esc(names.slice(0, 5).map(n => cut(n, 40)).join(', '))}${names.length > 5 ? ` and ${names.length - 5} more` : ''}</span>` : '';
      const label = { address: 'address', site: 'website', page: 'page', '#': 'spot on the page', 'link text': 'linked words' };
      return `<span class="cv-title">${esc(title)}</span>${who}` +
        c.parts.map(p => `<span class="cv-part"><b>${esc(label[p.part] || p.part)}</b> ${fromTo(p.from, p.to)}</span>`).join('') +
        (c.each ? '<span class="cv-note">Each link has its own new address. Often that’s click tracking added by the email platform, so check where they end up.</span>' : '') + mso;
    }

    function pictureHtml(c) {
      const first = c.items[0], pic = first.after || first.before, n = c.items.length;
      const title = pic.name || pic.alt || (pic.kind === 'background' ? 'Background image' : 'Image');
      const thumb = (side, x) => {
        if (!x) return '';
        const src = x.file >= 0 ? side.files.url(x.file, true) : x.scheme === 'data' ? (/^data:image\//i.test(x.src) ? x.src : null) : x.remote && prefs.images ? x.src : null;
        const box = c.box ? `<i style="left:${c.box[0] * 100}%;top:${c.box[1] * 100}%;right:${(1 - c.box[2]) * 100}%;bottom:${(1 - c.box[3]) * 100}%"></i>` : '';
        return `<span class="thumb">${src ? `<span class="cv-shot"><img src="${esc(src)}" alt="" loading="lazy">${box}</span>` : `<span>${x.remote ? (prefs.images ? 'remote' : 'blocked') : 'missing'}</span>`}</span>`;
      };
      const size = c.natural && c.natural[0] !== c.natural[1] ? ` It went from ${c.natural[0]} to ${c.natural[1]} px.` : '';
      const says = {
        replaced: ({
          identical: 'The file was saved again, but every pixel is the same.',
          close: 'The file was saved again. Nothing stands out, but check any small type in it.',
          part: 'Part of the picture looks different, marked here.',
          different: 'The picture is different.',
        }[c.look] || 'The file is different.') + size,
        renamed: 'Same picture, new file name.', address: '', hosted: 'Now loads from the web.', local: 'No longer loads from the web.', path: 'Points to another file.',
        found: 'The file was missing before.', lost: 'The file is missing now.',
      }[c.picture];
      const facts = c.facts.map(f => (f.what === 'kind'
        ? `<span class="cv-note">${f.to === 'background' ? 'It’s a background image now, so nothing shows where backgrounds don’t load.' : 'It was a background image before.'}</span>`
        : f.what === 'moved' ? '<span class="cv-note">It’s in another place now.</span>' : f.what === 'shown' ? `<span class="cv-note">${Compare.shownText(f.from, f.to)}.</span>` : f.what === 'alt'
        ? `<span class="cv-part"><b>alt text</b> ${f.from === null ? '<del>none</del>' : `<del>${esc(f.from || 'alt=""')}</del>`} ${f.to === null ? '<ins>none</ins>' : `<ins>${esc(f.to || 'alt=""')}</ins>`}</span>`
        : `<span class="cv-part"><b>size</b> ${fromTo(f.from || 'not set', f.to || 'not set')}</span>`)).join('');
      const label = { address: 'address', site: 'website', page: 'path' };
      return `${tag(c)}<span class="cv-title">${esc(cut(title, 90))}${n > 1 ? ` <small>and ${n - 1} more</small>` : ''}</span>
        <span class="cv-thumbs">${thumb(v.before, first.before)}${first.before && first.after ? '<span class="cv-arrow">→</span>' : ''}${thumb(v.after, first.after)}</span>
        ${says ? `<span class="cv-note">${says}</span>` : ''}
        ${c.parts.map(p => `<span class="cv-part"><b>${esc(label[p.part] || p.part)}</b> ${fromTo(p.from, p.to)}</span>`).join('')}
        ${/^(renamed|hosted|local|path)$/.test(c.picture) ? `<span class="cv-part">${fromTo(first.before.src, first.after.src)}</span>` : ''}${facts}`;
    }

    function styleHtml(c) {
      const x = c.items[0].after || c.items[0].before, n = c.items.length;
      const who = c.kind === 'rule' ? `<code>${esc(cut(x.selector, 80))}</code>${x.media ? ` <small>${esc(cut(x.media, 60))}</small>` : ''}`
        : c.kind === 'spacing' ? (x.prev ? 'After “' + esc(cut(x.prev, 50)) + '”' : 'At the top')
        : x.label ? '“' + esc(cut(x.label, 50)) + '”' : `<code>&lt;${esc(x.tag)}&gt;</code>`;
      const swatch = val => { const m = /#[0-9a-f]{3,8}\b|rgba?\([\d\s.,%/]*\)/i.exec(val || ''); return m ? `<i class="cv-swatch" style="background:${esc(m[0])}"></i>` : ''; };
      const val = (t, x2) => (x2 == null ? '' : `<${t}>${swatch(x2)}${esc(cut(x2 || '(empty)', 120))}</${t}>`);
      const parts = c.parts.slice(0, 8).map(p => (c.kind === 'break' ? `<span class="cv-note">${esc(Compare.breakText(p))}</span>`
        : c.kind === 'spacing' ? `<span class="cv-part">${p.to ? `<ins>${esc(Compare.emptyText(p.to))}</ins> added` : `<del>${esc(Compare.emptyText(p.from))}</del> removed`}</span>`
        : `<span class="cv-part"><b>${esc(p.name || 'rule')}</b> ${val('del', p.from)} ${val('ins', p.to)}</span>`)).join('');
      return `<span class="cv-title cv-small">${who}${n > 1 ? ` <small>and ${n - 1} more</small>` : ''}</span>${parts}${c.parts.length > 8 ? `<span class="cv-note">and ${c.parts.length - 8} more</span>` : ''}`;
    }

    /* Drawing */

    function render() {
      const { pane, d } = v;
      v.cards.forEach(c => { if (c.picture) c.html = pictureHtml(c.picture); });
      const seg = (act, label, opts, cls) => `<div class="seg${cls || ''}" role="group" aria-label="${label}">${opts.map(([val, text, title]) => `<button data-cv="${act}" data-v="${val}" title="${title}">${text}</button>`).join('')}</div>`;
      pane.innerHTML = `<div class="cv" id="cv">
        <div class="pv-bar">
          <label class="cv-with"><span>Compare with</span><select id="cv-with"></select></label>
          <button class="tog tog-plain" data-cv="swap" title="Swap before and after">⇄ Swap</button>
          ${seg('show', 'What to show', [['list', 'Changes', 'The list of changes'], ['both', 'Side by side', 'Both versions'], ['before', 'Before', 'Only this version'], ['after', 'After', 'Only this version']])}
          ${seg('width', 'Preview width', [['desktop', 'Desktop', 'The desktop layout, scaled to fit'], ['phone', 'Phone', '375 px wide']], ' cv-look')}
          <button class="tog tog-plain cv-look" data-cv="marks" title="Show or hide the marks on changed words, links and images">Marks</button>
        </div>
        <div class="cv-body">
          ${SIDES.map(k => `<section class="cv-side cv-${k}" aria-label="${k === 'before' ? 'Before' : 'After'}">
            <div class="cv-cap"><b>${k === 'before' ? 'Before' : 'After'}</b><span title="${esc(v[k].rec.name)}">${esc(nameOf(v[k].rec, v[k === 'before' ? 'after' : 'before'].rec))}</span></div>
            <div class="cv-stage"><iframe class="cv-frame" title="${k === 'before' ? 'Before' : 'After'}" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"></iframe></div>
          </section>`).join('')}
          <aside class="cv-list" aria-label="Changes">
            <div class="cv-sum">
              <div class="cv-total">${totalHtml()}</div>
              ${v.cards.length ? `<div class="cv-steps"><button data-cv="prev" title="Previous change (P)" aria-label="Previous change">${CHEVRON[0]}</button><button data-cv="next" title="Next change (N)" aria-label="Next change">${CHEVRON[1]}</button></div>
              <button class="btn" data-cv="copy">Copy summary</button>` : ''}
            </div>
            <div class="cv-cards" id="cv-cards">${listHtml()}</div>
          </aside>
        </div>
      </div>`;
      fillPicker();
      v.desktop = desktopWidth();
      SIDES.forEach(k => { v[k].stage = pane.querySelector(`.cv-${k} .cv-stage`); v[k].frame = pane.querySelector(`.cv-${k} iframe`); });
      v.watch = new ResizeObserver(resize);
      v.watch.observe(pane);
      resize();
      SIDES.forEach(k => draw(v[k]));
      lookAtPictures();
    }

    function totalHtml() {
      const { d } = v;
      if (!d.count) {
        const what = [d.styles.length ? 'the styling' : d.outlook ? 'the code for Outlook' : '', d.plain.length ? 'the plain-text version' : ''].filter(Boolean);
        return `<b>${what.length || !d.sameCode ? `Only ${what.join(' and ') || 'the code'} changed` : 'No differences'}</b>`;
      }
      const n = (list, one, many) => (list.length ? count(list.length, one, many) : '');
      return `<b>${count(d.count, 'change')}</b><span>${[n(d.inbox, 'inbox preview', 'inbox preview'), n(d.text, 'text edit'), n(d.looks, 'formatting', 'formatting'), n(d.links, 'link'), n(d.pictures, 'image'), n(d.attached, d.zip ? 'other file' : 'attachment')].filter(Boolean).join(' · ')}</span>`;
    }

    function listHtml() {
      const { d, cards } = v;
      const out = [];
      if (d.alike < 0.25 && d.count) out.push('<div class="callout">These two share very little text, so they may not be versions of the same email.</div>');
      if (!d.count) {
        const listed = cards.length || d.outlook;
        out.push(`<p class="cv-same">${d.sameCode && !listed ? 'These two files have the same content.' : 'The words, links and images people see are the same in both. ' + (listed ? 'What’s different is listed below.' : 'Only the code is different.')}</p>`);
      }
      const card = (c, i) => `<button class="cv-card" data-card="${i}">${c.html}</button>`;
      const groups = [...new Set(cards.map(c => c.group))];
      for (const g of groups) {
        const rows = cards.map((c, i) => (c.group === g ? card(c, i) : '')).join('');
        const n = cards.filter(c => c.group === g).length;
        if (MORE.includes(g)) {
          const style = g === 'Layout and style';
          out.push(`<details class="cv-group cv-more"${d.count ? '' : ' open'}><summary>${esc(g)} <span>${style ? d.styles.length + d.outlook : n}</span></summary>${rows}
            ${style && d.styles.length > n ? `<p class="ilist-note">${d.styles.length - n} more aren’t listed.</p>` : ''}${style && d.outlook ? '<p class="ilist-note">The code only Outlook reads changed too.</p>' : ''}</details>`);
        } else out.push(`<section class="cv-group"><h3>${esc(g)} <span>${n}</span></h3>${rows}${g === 'Images' ? webNote() : ''}</section>`);
      }
      if (!d.pictures.length) out.push(webNote());
      if (d.plainForgotten) out.push('<div class="callout callout-warn">The plain-text version wasn’t updated. It still has the old wording.</div>');
      if (d.outlook && !d.styles.length) out.push('<p class="ilist-note">The code only Outlook reads changed.</p>');
      const row = (c, word, cls) => `<li><span class="chip chip-${cls}">${word}</span> ${esc(c.title)}</li>`;
      const { fresh, fixed } = d.checks;
      if (fresh.length || fixed.length) out.push(`<section class="cv-group"><h3>Checks</h3><ul class="cv-checks">${fresh.map(c => row(c, 'new', c.level === 'error' ? 'err' : 'warn')).join('')}${fixed.map(c => row(c, 'fixed', 'ok')).join('')}</ul></section>`);
      return out.join('');
    }

    const onWeb = side => side.is.pictures.some(p => p.remote && !p.pixel);
    const webNote = () => (!prefs.images && (onWeb(v.before) || onWeb(v.after)) ? '<p class="ilist-note">Images are blocked, so the ones on the web don’t show here. <button class="link-btn" data-cv="images">Show images</button></p>' : '') + (v.d.onWeb ? `<p class="ilist-note">${v.d.onWeb === 1 ? '1 image has' : v.d.onWeb + ' images have'} the same web address in both. If a picture was replaced at its address, that can’t be seen here.</p>` : '');

    function draw(side) {
      const { p, a, files, key, is, frame } = side;
      const html = a.hasHtml ? p.html : Inspect.textToHtml(p.text && p.text.trim() ? p.text : 'This message has no readable body.');
      const mine = () => v && v[key] === side;
      app.whenReady(frame, doc => { if (mine()) hookUp(side, doc); });
      frame.onload = () => { if (mine()) v.anchors = null; }; // pictures move things around
      frame.srcdoc = Inspect.renderDoc(html, {
        scheme: 'light', images: prefs.images, resolve: files.resolve, stylesheet: files.stylesheet,
        colorSchemeMeta: a.dark.meta, darkStyles: a.dark.media,
        edit(doc) {
          const style = doc.createElement('style');
          style.textContent = MARK_CSS;
          doc.head.appendChild(style);
          doc.documentElement.toggleAttribute('data-mi-marks', prefs.cmp.marks);
          const words = [], kinds = { before: { chg: 'del', del: 'del', mov: 'mov', fmt: 'fmt' }, after: { chg: 'add', add: 'add', mov: 'mov', fmt: 'fmt' } }[key];
          v.cards.forEach((c, i) => c.places.forEach((p, n) => {
            const at = p[key];
            if (!at || c.group === 'Layout and style') return;
            if (at.words.length && kinds[c.kind]) words.push({ words: at.words, card: i, place: n, kind: kinds[c.kind] });
            const el = /^(Links|Images)$/.test(c.group) && elementFor(doc, at.ref);
            if (el) { el.setAttribute('data-mi', c.kind); el.setAttribute('data-mi-card', i); el.setAttribute('data-mi-place', n); }
          }));
          const blocks = Compare.textBlocks(doc, Inspect.visibility(doc));
          if (blocks.length !== is.blocks.length || blocks.some((b, i) => b.words.length !== is.blocks[i].words.length)) return; // never mark the wrong words
          markWords(blocks, words);
        },
      });
    }

    function elementFor(doc, ref) {
      if (ref === 'body') return doc.body;
      const [type, i] = String(ref || '').split(':');
      return Inspect.elementsOf[type] ? Inspect.elementsOf[type](doc)[+i] : null;
    }

    function hookUp(side, doc) {
      doc.addEventListener('click', e => {
        const el = e.target.closest && e.target.closest('[data-mi-card]');
        if (!el || !prefs.cmp.marks) return;
        e.preventDefault(); // a marked link shows its change instead of opening
        select(+el.getAttribute('data-mi-card'), { el, from: side.key });
      });
      app.listenInside(doc);
      const lead = () => { if (v) { v.driver = side.key; } };
      ['pointerdown', 'pointermove', 'wheel', 'touchstart', 'keydown'].forEach(t => doc.addEventListener(t, lead, { passive: true }));
      side.frame.contentWindow.addEventListener('scroll', () => follow(side), { passive: true });
      resize();
    }

    /* Sizes: the desktop layout is drawn at full width and scaled down to fit */

    // Wide enough that neither version switches to its phone layout.
    function desktopWidth() {
      let w = 680;
      for (const k of SIDES) {
        for (const r of v[k].is.rules) {
          for (const m of r.media.matchAll(/(?:max-(?:device-)?width\s*:|width\s*<=?)\s*(\d+(?:\.\d+)?)px/gi)) if (+m[1] < 1000) w = Math.max(w, Math.ceil(+m[1]) + 1);
        }
      }
      return w;
    }

    // Small panes show one thing at a time, medium ones the list and one version.
    const VIEWS = { s: ['list', 'before', 'after'], m: ['after', 'before'], l: ['both', 'before', 'after'] };
    const sizeNow = () => (v.pane.clientWidth < 620 ? 's' : v.pane.clientWidth < 860 ? 'm' : 'l');
    // What was chosen to be shown, or the first thing that fits.
    const usualView = () => { const fit = VIEWS[sizeNow()]; return fit.includes(prefs.cmp.show) ? prefs.cmp.show : fit[0]; };

    function resize() {
      const el = v && v.pane.querySelector('#cv');
      if (!el || !v.pane.clientWidth) return;
      const size = sizeNow(), allowed = VIEWS[size];
      if (el.dataset.size !== size) v.peek = '';
      const shown = v.peek || usualView();
      const width = prefs.cmp.width || (size === 's' ? 'phone' : 'desktop');
      el.dataset.size = size;
      el.dataset.show = v.shown = shown;
      const press = (act, on) => el.querySelectorAll(`[data-cv="${act}"]`).forEach(b => {
        b.setAttribute('aria-pressed', String(on(b.dataset.v)));
        if (act === 'show') b.hidden = !allowed.includes(b.dataset.v);
      });
      press('show', x => x === shown);
      press('width', x => x === width);
      press('marks', () => prefs.cmp.marks);
      for (const k of SIDES) {
        const { stage, frame } = v[k], w = stage.clientWidth, h = stage.clientHeight;
        if (!w) continue;
        const full = width === 'phone' ? 375 : Math.max(v.desktop, w), s = Math.min(1, w / full);
        Object.assign(frame.style, { width: full + 'px', height: h / s + 'px', transform: `scale(${s})`, left: Math.max(0, (w - full * s) / 2) + 'px' });
        const doc = frame.contentDocument;
        if (doc && doc.documentElement) doc.documentElement.style.setProperty('--mi-w', (2 / s).toFixed(2) + 'px');
      }
      v.anchors = null;
    }

    /* Scrolling both together: matching paragraphs stay level */

    const otherOf = key => (key === 'before' ? 'after' : 'before');
    const scrollerOf = side => { const d = side.frame.contentDocument; return d && (d.scrollingElement || d.documentElement); };

    function findAnchors() {
      const tops = SIDES.map(k => {
        const doc = v[k].frame.contentDocument, y0 = scrollerOf(v[k]).scrollTop;
        return Compare.textBlocks(doc, Inspect.visibility(doc)).map(b => {
          const n = b.nodes.find(x => x.nodeType === 3), r = n && n.parentElement.getBoundingClientRect();
          return r && (r.width || r.height) ? r.top + y0 : null;
        });
      });
      const out = [[0, 0]];
      for (const [i, j] of v.d.pairs) {
        const a = tops[0][i], b = tops[1][j], last = out[out.length - 1];
        if (a != null && b != null && a > last[0] && b > last[1]) out.push([a, b]);
      }
      const end = SIDES.map(k => scrollerOf(v[k]).scrollHeight), last = out[out.length - 1];
      out.push([Math.max(end[0], last[0] + 1), Math.max(end[1], last[1] + 1)]);
      return out;
    }

    // Where a height in one version falls in the other.
    function level(y, key) {
      if (!v.anchors) v.anchors = findAnchors();
      const s = key === 'before' ? 0 : 1, t = 1 - s;
      let k = 1;
      while (k < v.anchors.length - 1 && v.anchors[k][s] < y) k++;
      const a = v.anchors[k - 1], b = v.anchors[k];
      return a[t] + (b[t] - a[t]) * Math.min(1, Math.max(0, (y - a[s]) / (b[s] - a[s])));
    }

    function follow(side) {
      if (!v || v.shown !== 'both' || v.driver !== side.key || Date.now() < v.quiet) return;
      const a = scrollerOf(side), b = scrollerOf(v[otherOf(side.key)]);
      if (!a || !b) return;
      // The line compared slides from the top edge to the bottom edge, so both reach the ends together.
      const room = a.scrollHeight - a.clientHeight;
      const y = room > 0 ? a.scrollTop * a.scrollHeight / room : 0;
      b.scrollTop = level(y, side.key) * (b.scrollHeight - b.clientHeight) / b.scrollHeight;
    }

    function scrollTo(side, y) {
      const sc = scrollerOf(side);
      if (!sc) return;
      const top = Math.max(0, y - sc.clientHeight * 0.4);
      side.frame.contentWindow.scrollTo({ top, behavior: app.reduceMotion() ? 'auto' : 'smooth' });
    }

    /* Selecting a change */

    // What to light up in one version for place n of change i.
    function targets(side, i, n) {
      const c = v.cards[i], doc = side.frame.contentDocument;
      if (!doc || !doc.body) return [];
      if (c.selector) {
        try { return [...doc.body.querySelectorAll((c.selector[side.key] || '').replace(/::?[\w-]+(\([^)]*\))?/g, '') || 'x-none')]; } catch (e) { return []; }
      }
      const words = [...doc.querySelectorAll(`mi-mark[data-mi-card="${i}"][data-mi-place="${n}"]`)];
      return words.length ? words : [c.places[n] && c.places[n][side.key] && elementFor(doc, c.places[n][side.key].ref)].filter(Boolean);
    }

    // Shows change i in both versions. Choosing the same one again moves to its next place.
    function select(i, opts) {
      opts = opts || {};
      const c = v.cards[i];
      if (!c) return;
      const places = Math.max(1, c.places.length);
      v.step = opts.el ? +opts.el.getAttribute('data-mi-place') || 0 : v.at === i ? (v.step + 1) % places : 0;
      v.at = i;
      v.pane.querySelectorAll('.cv-card.on').forEach(el => { el.classList.remove('on'); el.removeAttribute('aria-current'); });
      const cardEl = v.pane.querySelector(`.cv-card[data-card="${i}"]`);
      const group = cardEl.closest('details');
      if (group) group.open = true;
      cardEl.classList.add('on');
      cardEl.setAttribute('aria-current', 'true');
      cardEl.scrollIntoView({ block: 'nearest' });

      const found = {};
      for (const k of SIDES) {
        const doc = v[k].frame.contentDocument;
        if (!doc || !doc.body) continue;
        doc.querySelectorAll('[data-mi-on]').forEach(el => el.removeAttribute('data-mi-on'));
        const all = targets(v[k], i, v.step);
        if (!all.length) continue;
        all.forEach(x => x.setAttribute('data-mi-on', ''));
        found[k] = opts.el && k === opts.from ? opts.el : all.find(x => x.getClientRects().length) || all[0];
      }
      // With one version on screen, a change that's only in the other shows that one for now.
      const usual = usualView(), first = opts.from || (usual === 'before' ? 'before' : 'after');
      const has = found[first] ? first : found[otherOf(first)] ? otherOf(first) : '';
      v.peek = '';
      if (usual === 'list' && has) setPref('show', has);
      else if (usual !== 'both' && has && has !== usual) v.peek = has;
      resize();
      const top = {};
      for (const k of SIDES) {
        const r = found[k] && found[k].getBoundingClientRect();
        if (r && (r.width || r.height)) top[k] = r.top + scrollerOf(v[k]).scrollTop;
      }
      if (top.before == null && top.after == null) {
        if (has) app.toast('That part is hidden in this view.');
        return;
      }
      v.quiet = Date.now() + 900; // no following while both glide to the place
      for (const k of SIDES) {
        if (k === opts.from || !v[k].stage.clientWidth) continue;
        const o = otherOf(k);
        scrollTo(v[k], top[k] != null ? top[k] : level(top[o], o));
      }
    }

    function step(by) {
      const n = v.d.count || v.cards.length;
      if (n) { v.step = -1; select(v.at < 0 ? (by > 0 ? 0 : n - 1) : (v.at + by + n) % n); }
    }

    /* Replaced pictures: did the picture change, or was the file only saved again? */

    const MOST_PIXELS = 4e6; // compared at real size up to here, scaled down beyond

    async function lookAtPictures() {
      const mine = v;
      for (const c of v.cards) {
        const pic = c.picture;
        if (!pic || pic.picture !== 'replaced') continue;
        try {
          const { before, after } = pic.items[0];
          const [a, b] = await Promise.all([[mine.before, before], [mine.after, after]].map(async ([side, x]) => {
            const img = new Image();
            img.src = x.file >= 0 ? side.files.url(x.file, true) : x.src;
            await img.decode();
            return img;
          }));
          if (v !== mine) return;
          const sizes = [a, b].map(i => [i.naturalWidth, i.naturalHeight]), shape = sizes.map(([w, h]) => w / h);
          const found = { natural: sizes.map(x => x.join(' × ')), look: 'different', box: null };
          if (Math.abs(shape[0] / shape[1] - 1) < 0.02) {
            const small = sizes[0][0] < sizes[1][0] ? sizes[0] : sizes[1];
            const scale = Math.min(1, Math.sqrt(MOST_PIXELS / (small[0] * small[1])));
            const w = Math.max(1, Math.round(small[0] * scale)), h = Math.max(1, Math.round(small[1] * scale));
            const px = [a, b].map(i => {
              const g = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true });
              g.imageSmoothingQuality = 'high';
              g.drawImage(i, 0, 0, w, h);
              return g.getImageData(0, 0, w, h).data;
            });
            Object.assign(found, Compare.pixelDiff(px[0], px[1], w, h));
            // Every pixel was only looked at if neither picture had to be scaled.
            if (found.look === 'identical' && (scale < 1 || found.natural[0] !== found.natural[1])) found.look = 'close';
          }
          Object.assign(pic, found);
        } catch (e) { continue; } // a picture this browser can't open or read
        const el = v.pane.querySelector(`.cv-card[data-card="${v.cards.indexOf(c)}"]`);
        if (el) el.innerHTML = c.html = pictureHtml(pic);
      }
    }

    /* Events */

    function setPref(k, val) { prefs.cmp[k] = val; app.savePrefs(); resize(); }

    function onChange(e) {
      if (e.target.id !== 'cv-with') return;
      if (e.target.value === '+') { fillPicker(); app.addVersion(); } else pick(e.target.value);
    }

    function onClick(e) {
      const cardEl = e.target.closest('.cv-card'), el = e.target.closest('[data-cv]');
      if (cardEl) { select(+cardEl.dataset.card); return; }
      if (!el) return;
      switch (el.dataset.cv) {
        case 'show': v.peek = ''; setPref('show', el.dataset.v); break;
        case 'images': app.toggleImages(); break;
        case 'width': setPref('width', el.dataset.v); break;
        case 'marks':
          setPref('marks', !prefs.cmp.marks);
          SIDES.forEach(k => { const d = v[k].frame.contentDocument; if (d) d.documentElement.toggleAttribute('data-mi-marks', prefs.cmp.marks); });
          break;
        case 'swap': partners.set(v.cur.rec.id, { id: v.other.id, swap: !v.swap }); app.reopen(); break;
        case 'next': step(1); break;
        case 'prev': step(-1); break;
        case 'copy': app.copy(Compare.summary(v.d, nameOf(v.before.rec, v.after.rec), nameOf(v.after.rec, v.before.rec)), 'the summary'); break;
        case 'add': app.addVersion(); break;
        case 'sample': app.addSampleVersion(); break;
        case 'pick': pick(el.dataset.id); break;
        default: break;
      }
    }

    return {
      show, close,
      // Compares `rec` with `other` the next time it's on this tab.
      pair: (rec, other) => { partners.set(rec.id, { id: other.id }); },
      // True while this tab is asking for the other version.
      waiting: () => !!v && !v.other,
      // Shortcuts while the tab is open. True if the key was used.
      key(k) {
        if (!v || !v.cards) return false;
        if (k === 'n' || k === 'p') step(k === 'n' ? 1 : -1);
        else if (k === 'w') setPref('width', v.pane.querySelector('[data-cv="width"][aria-pressed="false"]').dataset.v);
        else return false;
        return true;
      },
    };
  }

  root.CompareView = { create };
})(typeof self !== 'undefined' ? self : this);
