/*
 * Mail Inspector — comparing two versions of an email.
 *
 *  • read()         what a version says and shows: words, links, pictures, styles (needs a DOM)
 *  • diff()         the differences between two of those, grouped for reading
 *  • summary()      the same differences as plain text, to paste into a comment
 *  • versionOf(), fingerprint(), likeness()  spot which emails are versions of each other
 *
 * Everything except read() and textBlocks() also runs in Node.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./refs.js'), require('./inspect.js'));
  else root.Compare = factory(root.Refs, root.Inspect);
})(typeof self !== 'undefined' ? self : this, function (Refs, Inspect) {
  'use strict';

  /* ── Matching two lists ─────────────────────────────────────────────── */

  const MAX_CELLS = 4e6;

  /**
   * The best run of matches between two lists of strings, as [[i, j], …] in order.
   * Items that appear exactly once in both lists are matched first, which keeps
   * sentences together. What's left between them is solved exactly.
   */
  function match(a, b, weigh) {
    const ids = new Map(), weights = [];
    const id = s => {
      if (!ids.has(s)) { ids.set(s, ids.size); weights.push(weigh ? weigh(s) : 1); }
      return ids.get(s);
    };
    const A = Int32Array.from(a, id), B = Int32Array.from(b, id);
    const out = [];

    function unique(a0, a1, b0, b1) {
      const seen = new Map(); // id → [times in a, place in a, times in b, place in b]
      for (let i = a0; i < a1; i++) { const e = seen.get(A[i]); if (e) e[0]++; else seen.set(A[i], [1, i, 0, 0]); }
      for (let j = b0; j < b1; j++) { const e = seen.get(B[j]); if (e) { e[2]++; e[3] = j; } }
      const pairs = [...seen.values()].filter(e => e[0] === 1 && e[2] === 1).map(e => [e[1], e[3]]);
      // Longest increasing run of b places: anchors that don't cross each other.
      const tails = [], prev = [];
      pairs.forEach(([, j], k) => {
        let lo = 0, hi = tails.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (pairs[tails[mid]][1] < j) lo = mid + 1; else hi = mid; }
        prev[k] = lo ? tails[lo - 1] : -1;
        tails[lo] = k;
      });
      const run = [];
      for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) run.push(pairs[k]);
      return run.reverse();
    }

    function exact(a0, a1, b0, b1) {
      const n = a1 - a0, m = b1 - b0, w = m + 1;
      const best = new Uint32Array((n + 1) * w);
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          best[i * w + j] = A[a0 + i] === B[b0 + j] ? best[(i + 1) * w + j + 1] + weights[A[a0 + i]]
            : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
        }
      }
      for (let i = 0, j = 0; i < n && j < m;) {
        if (A[a0 + i] === B[b0 + j]) out.push([a0 + i++, b0 + j++]);
        else if (best[(i + 1) * w + j] >= best[i * w + j + 1]) i++;
        else j++;
      }
    }

    (function solve(a0, a1, b0, b1) {
      while (a0 < a1 && b0 < b1 && A[a0] === B[b0]) out.push([a0++, b0++]);
      let tail = 0;
      while (a0 < a1 && b0 < b1 && A[a1 - 1] === B[b1 - 1]) { a1--; b1--; tail++; }
      if (a0 < a1 && b0 < b1) {
        const anchors = unique(a0, a1, b0, b1);
        if (anchors.length) {
          for (const [i, j] of anchors) { solve(a0, i, b0, j); out.push([i, j]); a0 = i + 1; b0 = j + 1; }
          solve(a0, a1, b0, b1);
        } else if ((a1 - a0) * (b1 - b0) <= MAX_CELLS) exact(a0, a1, b0, b1);
      }
      for (let k = 0; k < tail; k++) out.push([a1 + k, b1 + k]);
    })(0, A.length, 0, B.length);
    return out;
  }

  /* ── Words ──────────────────────────────────────────────────────────── */

  // Template tags, prices, dates and web addresses stay whole. Punctuation stands on its
  // own, and Chinese and Japanese go one character at a time.
  const CJK = '\\u3040-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff';
  const LETTER = `(?:(?![${CJK}])[\\p{L}\\p{N}\\p{M}])`;
  const WORD = new RegExp([
    ...Refs.TAG_STYLES.map(r => r.source),
    `[$€£¥]?${LETTER}+(?:[’'.,:\\-@_&/+=?%#~]{1,3}${LETTER}+)*%?`,
    '\\p{Extended_Pictographic}(?:\\ufe0f|\\u200d\\p{Extended_Pictographic}|[\\u{1f3fb}-\\u{1f3ff}])*',
    '[^\\s\\u0001]',
  ].join('|'), 'gu');

  // "Save 20%, today" → Save · 20% · , · today. `gap` says if a space came before.
  function wordsIn(text) {
    const out = [];
    let last = 0;
    for (const m of text.matchAll(WORD)) {
      out.push({ s: m[0].normalize('NFC'), gap: /\s/.test(text.slice(last, m.index)), from: m.index, to: m.index + m[0].length });
      last = m.index + m[0].length;
    }
    return out;
  }

  const isWordy = s => /[\p{L}\p{N}]/u.test(s);
  const heft = s => (isWordy(s) ? Math.min(s.length, 8) : 0); // how much a word tells two texts apart
  const joinWords = words => words.map((w, i) => (i && w.gap ? ' ' : '') + w.s).join('');

  const BLOCK = /^(P|DIV|TR|TD|TH|TABLE|H[1-6]|UL|OL|LI|BLOCKQUOTE|SECTION|ARTICLE|HEADER|FOOTER|CENTER|HR|PRE|DL|DT|DD|ADDRESS|FIGURE|FIGCAPTION|TBODY|THEAD|TFOOT|CAPTION|MAIN|NAV|ASIDE|FORM|FIELDSET|BUTTON)$/;

  /**
   * An email's text in reading order, as blocks (paragraphs, cells, list items) of words:
   * [{ words, hidden, nodes, offsets }]. The preview holds the same text in the same
   * order, so block 4, word 2 of the source is block 4, word 2 there. nodes and offsets
   * say where each character of the block sits, for marking it. A word's `br` says that
   * a line break comes before it.
   */
  function textBlocks(doc, vis) {
    const blocks = [];
    let text = '', nodes = [], offsets = [], hidden = null, breaks = 0;
    const put = (ch, node, k) => { text += ch; for (let i = 0; i < ch.length; i++) { nodes.push(node); offsets.push(k + i); } };
    const flush = () => {
      const words = wordsIn(text);
      words.forEach((w, k) => { for (let c = k ? words[k - 1].to : w.from; c < w.from; c++) if (nodes[c].nodeName === 'BR') w.br = true; });
      if (words.length) blocks.push({ words, hidden: hidden || '', nodes, offsets });
      text = ''; nodes = []; offsets = []; hidden = null; breaks = 0;
    };
    (function walk(parent, pre) {
      for (const n of parent.childNodes) {
        if (n.nodeType === 3) {
          const v = n.nodeValue;
          const seen = Inspect.stripInvisible(v).trim() ? vis.text(n) : null;
          if (seen !== null) {
            if (hidden !== null && hidden !== seen) flush(); // hidden and visible text stay apart
            hidden = seen;
            breaks = 0;
          }
          for (let k = 0; k < v.length; k++) {
            if (pre && v[k] === '\n') { flush(); hidden = seen; } else if (/[\s\u00a0]/.test(v[k])) { if (text && !text.endsWith(' ')) put(' ', n, k); } else if (Inspect.stripInvisible(v[k])) put(v[k], n, k);
          }
          continue;
        }
        if (n.nodeType !== 1 || Inspect.SKIP_TEXT.has(n.nodeName)) continue;
        if (n.nodeName === 'BR') { put(' ', n, 0); if (++breaks > 1) flush(); continue; }
        if (n.nodeName === 'IMG') { put(' ', n, 0); continue; }
        const style = (n.getAttribute('style') || '').toLowerCase();
        const display = (/(?:^|;)\s*display\s*:\s*([\w-]+)/.exec(style) || [])[1] || '';
        const inner = pre || n.nodeName === 'PRE' || /white-space\s*:\s*pre/.test(style);
        if (BLOCK.test(n.nodeName) || /^(block|flex|grid|table|list-item)/.test(display)) { flush(); walk(n, inner); flush(); continue; }
        const edge = /^(SUP|SUB)$/.test(n.nodeName) ? '\u0001' : /^inline-/.test(display) ? ' ' : ''; // "dose¹" is dose + 1, not dose1
        if (edge) put(edge, n, 0);
        walk(n, inner);
        if (edge) put(edge, n, 0);
      }
    })(doc.body || doc.documentElement, false);
    flush();
    return blocks;
  }

  /* ── Differences in wording ─────────────────────────────────────────── */

  // Edits separated only by a short word or two read better as one edit.
  // runs: [{ op: '=' | '~', a: [old words], b: [new words] }]
  function tidy(runs) {
    const size = ws => ws.reduce((n, w) => n + w.s.length + 1, 0);
    for (let again = true; again;) {
      again = false;
      for (let k = 1; k + 1 < runs.length; k++) {
        const [l, eq, r] = [runs[k - 1], runs[k], runs[k + 1]];
        if (eq.op !== '=' || l.op !== '~' || r.op !== '~') continue;
        const n = size(eq.a);
        if (n > Math.max(size(l.a), size(l.b)) || n > Math.max(size(r.a), size(r.b))) continue;
        runs.splice(k - 1, 3, { op: '~', a: l.a.concat(eq.a, r.a), b: l.b.concat(eq.b, r.b) });
        again = true;
        break;
      }
    }
    return runs;
  }

  // Long stretches that didn't change are cut to a few words around each edit.
  function excerpt(runs) {
    const KEEP = 7;
    const parts = [];
    const push = (op, words, lead) => {
      if (!words.length) return;
      const s = joinWords(words);
      parts.push({ op, text: (parts.length && (lead || words[0].gap) ? ' ' : '') + s });
    };
    runs.forEach((r, k) => {
      if (r.op === '~') { push('-', r.a); push('+', r.b, r.a.length > 0); return; }
      const first = k === 0, last = k === runs.length - 1, w = r.b;
      if (w.length <= KEEP * (first || last ? 1 : 2) + 4) { push('=', w); return; }
      if (!first) push('=', w.slice(0, KEEP));
      parts.push({ op: '…', text: first ? '… ' : last ? ' …' : ' … ' });
      if (!last) {
        const tail = w.slice(-KEEP);
        parts.push({ op: '=', text: joinWords(tail) });
      }
    });
    return parts;
  }

  /**
   * Compares two lists of blocks. Returns cards in reading order:
   *   type    'changed' | 'added' | 'removed' | 'moved'
   *   lines   what to show, each a list of { op: '=' | '-' | '+' | '…', text }
   *   before  the old words involved, as [block, word]; after: the new ones
   *   swaps   for each edit, which old word became which new one (only the first if it got longer or shorter)
   *   hidden  '' | 'some' | 'hidden', from the block's visibility
   * and `pairs`: blocks that correspond, [old, new], for scrolling the previews together.
   * Words in no card are the same in both, and in the same order.
   * nearA and nearB (optional) name the pictures in front of each block. They tell one
   * "Shop now" from the next.
   */
  function diffText(A, B, nearA, nearB) {
    const textOf = bl => joinWords(bl.words);
    // A space in front of a word is part of it: "Friday ." isn't "Friday."
    const at = (blocks, from, to) => {
      const out = [];
      for (let b = from; b < to; b++) blocks[b].words.forEach((w, k) => out.push({ s: w.s, gap: w.gap || k === 0, b, k }));
      return out;
    };
    const idOf = w => (w.gap ? '' : '\u0002') + w.s;
    const weigh = s => heft(s.replace('\u0002', '')) + 1;
    const mass = blocks => blocks.map(bl => bl.words.reduce((n, w) => n + heft(w.s), 0));
    const massA = mass(A), massB = mass(B);
    const same = sameBlocks();

    function sameBlocks() {
      const size = s => Math.min(s.length, 400) + 1;
      const alone = match(A.map(textOf), B.map(textOf), size);
      if (!nearA || !nearB) return alone;
      const mixed = (blocks, near) => blocks.concat(null).flatMap((bl, b) => (near[b] || []).map(s => ['\u0002' + s]).concat(bl ? [[textOf(bl), b]] : []));
      const a = mixed(A, nearA), b = mixed(B, nearB);
      const together = match(a.map(x => x[0]), b.map(x => x[0]), size).map(([i, j]) => [a[i][1], b[j][1]]).filter(p => p[0] !== undefined);
      const total = pairs => pairs.reduce((n, [i]) => n + size(textOf(A[i])), 0);
      return total(together) >= total(alone) ? together : alone; // never at the cost of matching less text
    }

    const cards = [], pairs = [], slots = [];
    let i0 = 0, j0 = 0;
    for (const [i1, j1] of same.concat([[A.length, B.length]])) {
      if (i0 < i1 || j0 < j1) gap(i0, i1, j0, j1);
      if (i1 < A.length) pairs.push([i1, j1]);
      i0 = i1 + 1; j0 = j1 + 1;
    }

    // Blocks between two that are identical: work out which old ones became which new ones.
    function gap(i0, i1, j0, j1) {
      const a = at(A, i0, i1), b = at(B, j0, j1);
      let hits = match(a.map(idOf), b.map(idOf), weigh);
      const shared = new Map();
      const key = (x, y) => x * 65536 + y;
      hits.forEach(([i, j]) => { const k = key(a[i].b, b[j].b); shared.set(k, (shared.get(k) || 0) + heft(a[i].s)); });
      // Sharing "the" and "you" doesn't make two paragraphs the same one.
      const linked = (x, y) => {
        const n = shared.get(key(x, y)) || 0, small = Math.min(massA[x], massB[y]);
        return small ? n / small >= 0.5 && (n >= 8 || n / Math.max(massA[x], massB[y]) >= 0.3) : textOf(A[x]) === textOf(B[y]);
      };
      hits = hits.filter(([i, j]) => linked(a[i].b, b[j].b));

      // Groups of blocks that belong together: usually one and one, more when a paragraph was split.
      const parent = new Map();
      const root = k => { while (parent.has(k)) k = parent.get(k); return k; };
      hits.forEach(([i, j]) => { const x = root('a' + a[i].b), y = root('b' + b[j].b); if (x !== y) parent.set(y, x); });
      const paired = new Set(hits.flatMap(([i, j]) => ['a' + a[i].b, 'b' + b[j].b]));
      const groups = new Map();
      const groupOf = k => { const r = root(k); if (!groups.has(r)) groups.set(r, { a: [], b: [] }); return groups.get(r); };
      a.forEach((w, i) => { if (paired.has('a' + w.b)) groupOf('a' + w.b).a.push(i); });
      b.forEach((w, j) => { if (paired.has('b' + w.b)) groupOf('b' + w.b).b.push(j); });
      // Matched again on their own, or a full stop here could be paired with one in the next paragraph.
      for (const g of groups.values()) {
        g.hits = match(g.a.map(i => idOf(a[i])), g.b.map(j => idOf(b[j])), weigh).map(([x, y]) => [g.a[x], g.b[y]]);
      }

      // Walk both sides together. Whatever has no partner goes into the slot where it was found.
      let i = i0, j = j0;
      const slotUpTo = (toA, toB) => {
        const slot = { a: [], b: [], at: cards.length };
        for (; i < toA; i++) if (!paired.has('a' + i)) slot.a.push(i);
        for (; j < toB; j++) if (!paired.has('b' + j)) slot.b.push(j);
        if (slot.a.length || slot.b.length) { cards.push(null); slots.push(slot); }
      };
      for (const g of [...groups.values()].sort((x, y) => x.b[0] - y.b[0])) {
        slotUpTo(a[g.a[0]].b, b[g.b[0]].b);
        pairs.push([a[g.a[0]].b, b[g.b[0]].b]);
        const runs = [];
        let pa = 0, pb = 0;
        const edit = (x, y) => { if (x.length || y.length) runs.push({ op: '~', a: x, b: y }); };
        for (const [hi, hj] of g.hits) {
          const x = [], y = [];
          while (g.a[pa] < hi) x.push(a[g.a[pa++]]);
          while (g.b[pb] < hj) y.push(b[g.b[pb++]]);
          edit(x, y);
          pa++; pb++;
          const last = runs[runs.length - 1];
          if (last && last.op === '=') { last.a.push(a[hi]); last.b.push(b[hj]); } else runs.push({ op: '=', a: [a[hi]], b: [b[hj]] });
        }
        edit(g.a.slice(pa).map(k => a[k]), g.b.slice(pb).map(k => b[k]));
        if (runs.some(r => r.op === '~')) cards.push(changed(tidy(runs)));
        slotUpTo(a[g.a[g.a.length - 1]].b, b[g.b[g.b.length - 1]].b); // put between the halves of a paragraph that was split
      }
      slotUpTo(i1, j1);
    }

    function changed(runs) {
      // When only a space came or went, the word in front makes that visible: "Friday." → "Friday ."
      runs.forEach((r, k) => {
        const before = runs[k - 1];
        if (r.op !== '~' || !before || before.op !== '=' || !before.a.length) return;
        if (r.a.length === r.b.length && r.a.every((w, i) => w.s === r.b[i].s)) { r.a.unshift(before.a.pop()); r.b.unshift(before.b.pop()); }
      });
      runs = runs.filter(r => r.a.length || r.b.length);
      const edits = runs.filter(r => r.op === '~');
      const first = runs[0].b[0] || runs[0].a[0];
      const spot = w => [w.b, w.k];
      return {
        type: 'changed', lines: [excerpt(runs)],
        before: edits.flatMap(r => r.a.map(spot)), after: edits.flatMap(r => r.b.map(spot)),
        swaps: edits.filter(r => r.a.length && r.b.length).flatMap(r => (r.a.length === r.b.length ? r.a : r.a.slice(0, 1)).map((w, i) => [spot(w), spot(r.b[i])])),
        hidden: (runs[0].b.length ? B[first.b] : A[first.b]).hidden,
      };
    }
    // Two texts that share little: only the words they both start or end with stay unmarked.
    function rewritten(a, b) {
      let i = 0, j = 0;
      while (i < a.length && i < b.length && idOf(a[i]) === idOf(b[i])) i++;
      while (j < a.length - i && j < b.length - i && idOf(a[a.length - 1 - j]) === idOf(b[b.length - 1 - j])) j++;
      const cutA = a.length - j, cutB = b.length - j;
      return [{ op: '=', a: a.slice(0, i), b: b.slice(0, i) }, { op: '~', a: a.slice(i, cutA), b: b.slice(i, cutB) }, { op: '=', a: a.slice(cutA), b: b.slice(cutB) }]
        .filter(r => r.a.length || r.b.length);
    }
    const whole = (blocks, list) => list.flatMap(b => blocks[b].words.map((w, k) => [b, k]));
    const line = (blocks, b, op) => [{ op, text: textOf(blocks[b]) }];

    // Text that left one place and turned up in another was moved.
    const gone = new Map();
    slots.forEach(s => s.a.forEach(x => { const t = textOf(A[x]); if (massA[x] >= 10) gone.set(t, (gone.get(t) || []).concat([[s, x]])); }));
    const moved = new Map();
    slots.forEach(s => {
      s.b = s.b.filter(y => {
        const from = (gone.get(textOf(B[y])) || []).shift();
        if (!from) return true;
        from[0].a = from[0].a.filter(x => x !== from[1]);
        moved.set(s, (moved.get(s) || []).concat([[from[1], y]]));
        return false;
      });
    });
    for (const s of slots) {
      const out = [];
      if (s.a.length === s.b.length && s.a.every((x, k) => A[x].hidden === B[s.b[k]].hidden)) {
        // The same number out as in: a headline or paragraph that was rewritten.
        s.a.forEach((x, k) => {
          const y = s.b[k];
          pairs.push([x, y]);
          out.push(changed(rewritten(at(A, x, x + 1), at(B, y, y + 1))));
        });
      } else {
        const side = (list, blocks, type, op) => {
          // Neighbours come and go together: a new section is one card.
          let group = [];
          const done = () => {
            if (group.length) out.push({ type, lines: group.map(b => line(blocks, b, op)), before: type === 'removed' ? whole(A, group) : [], after: type === 'added' ? whole(B, group) : [], hidden: blocks[group[0]].hidden });
            group = [];
          };
          list.forEach(b => { if (group.length && (blocks[b].hidden !== blocks[group[0]].hidden || b !== group[group.length - 1] + 1)) done(); group.push(b); });
          done();
        };
        side(s.a, A, 'removed', '-');
        side(s.b, B, 'added', '+');
      }
      (moved.get(s) || []).forEach(([x, y]) => out.push({ type: 'moved', lines: [line(B, y, '=')], before: whole(A, [x]), after: whole(B, [y]), hidden: B[y].hidden }));
      cards[s.at] = out;
    }
    pairs.sort((x, y) => x[1] - y[1]);
    let top = -1;
    return { cards: cards.flat().filter(Boolean), pairs: pairs.filter(p => p[0] > top && (top = p[0], true)) };
  }

  /* ── Words that stayed: are they still shown, and set the same way? ─── */

  /**
   * Which word became which. Words outside every card are the same in both and in the same
   * order, so the fifth one here is the fifth one there. Returns
   *   a, b     every word of each version: { s, b, k, hidden, look, el, br }
   *   same     [place in a, place in b] of each unchanged word
   *   more     the same for words that moved or were swapped for others
   *   rankA(i) how many unchanged words come before place i in a; rankB for b
   *   newA, newB  places of words in whole paragraphs that went, came or moved
   */
  function followWords(A, B, cards) {
    const list = blocks => blocks.flatMap((bl, b) => bl.words.map((w, k) => Object.assign({}, w, { b, k, hidden: bl.hidden || '' })));
    const a = list(A), b = list(B);
    const starts = blocks => { let n = 0; return blocks.map(bl => (n += bl.words.length) - bl.words.length); };
    const startA = starts(A), startB = starts(B);
    const inA = ([bl, k]) => startA[bl] + k, inB = ([bl, k]) => startB[bl] + k;
    const goneA = new Set(cards.flatMap(c => c.before.map(inA))), goneB = new Set(cards.flatMap(c => c.after.map(inB)));
    const rest = (words, gone) => words.map((w, i) => i).filter(i => !gone.has(i));
    const restA = rest(a, goneA), restB = rest(b, goneB);
    const rank = (words, gone) => { const out = [0]; words.forEach((w, i) => out.push(out[i] + (gone.has(i) ? 0 : 1))); return i => out[Math.min(i, words.length)]; };
    const whole = (side, at) => new Set(cards.filter(c => c.type !== 'changed').flatMap(c => c[side].map(at)));
    return {
      a, b,
      same: restA.slice(0, restB.length).map((i, r) => [i, restB[r]]),
      more: cards.flatMap(c => (c.type === 'moved' ? c.before.map((w, n) => [inA(w), inB(c.after[n])]) : (c.swaps || []).map(([x, y]) => [inA(x), inB(y)]))),
      rankA: rank(a, goneA), rankB: rank(b, goneB),
      newA: whole('before', inA), newB: whole('after', inB),
    };
  }

  const spot = w => [w.b, w.k];
  const unseen = (x, y) => x.hidden === 'hidden' && y.hidden === 'hidden';
  const phrase = (words, n) => { const w = words.slice(0, n || 12); return joinWords(w) + (words.length > w.length ? '…' : ''); };

  // Text that's in both, but hidden in one of them.
  function diffShown(t) {
    const cards = new Map();
    for (const [i, j] of t.same) {
      const x = t.a[i], y = t.b[j], key = x.b + ' ' + y.b;
      if (x.hidden === y.hidden) continue;
      if (!cards.has(key)) cards.set(key, { type: 'shown', from: x.hidden, to: y.hidden, words: [], before: [], after: [], hidden: '' });
      const c = cards.get(key);
      c.words.push(y); c.before.push(spot(x)); c.after.push(spot(y));
    }
    return [...cards.values()].map(({ words, ...c }) => Object.assign(c, { lines: [[{ op: '=', text: joinWords(words) }]] }));
  }
  const shownText = (from, to) => (to === 'hidden' ? 'Now hidden' : to === 'some' ? (from ? 'Now shown on some screens' : 'Now hidden on some screens')
    : from === 'hidden' ? 'Now visible' : 'Now visible on all screens');

  // Words that are set another way: bold, superscript, a heading… The same change in several
  // places is one card: { from: [], to: [], places: [{ label, before, after, elA, elB }] }.
  function diffLooks(t) {
    const cards = new Map();
    let last = null;
    for (const [i, j] of t.same.concat(t.more)) {
      const x = t.a[i], y = t.b[j];
      if (x.look === y.look || x.look === undefined || unseen(x, y)) { last = null; continue; }
      const had = x.look ? x.look.split(', ') : [], has = y.look ? y.look.split(', ') : [];
      const from = had.filter(l => !has.includes(l)), to = has.filter(l => !had.includes(l)), key = from + '→' + to;
      if (!from.length && !to.length) { last = null; continue; }
      if (last && last.key === key && last.i === i - 1 && last.j === j - 1 && last.block === y.b) {
        last.place.words.push(y); last.place.before.push(spot(x)); last.place.after.push(spot(y));
        last.i = i; last.j = j;
        continue;
      }
      if (!cards.has(key)) cards.set(key, { from, to, places: [] });
      const place = { words: [y], before: [spot(x)], after: [spot(y)], elA: x.el, elB: y.el };
      cards.get(key).places.push(place);
      last = { key, i, j, block: y.b, place };
    }
    return [...cards.values()].map(c => Object.assign(c, { places: c.places.map(({ words, ...p }) => Object.assign(p, { label: phrase(words) })) }));
  }
  const lookText = c => (c.from.length && c.to.length ? c.from.join(', ') + ' → ' + c.to.join(', ')
    : c.to.length ? 'now ' + c.to.join(', ') : 'no longer ' + c.from.join(', '));

  /* ── Differences in links ───────────────────────────────────────────── */

  function splitUrl(url) {
    const m = /^([a-z][a-z0-9+.-]*:(?:\/\/[^/?#]*)?)?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i.exec(url) || [];
    const decode = s => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch (e) { return s; } };
    const query = new Map();
    for (const p of (m[3] || '').split('&')) {
      if (!p) continue;
      const k = decode(p.split('=')[0]), v = decode(p.split('=').slice(1).join('='));
      query.set(k, query.has(k) ? query.get(k) + ', ' + v : v);
    }
    return { site: m[1] || '', page: m[2] || '', query, spot: m[4] || '' };
  }

  // What changed inside a web address: [{ part, from, to }]. part is 'address', 'site',
  // 'page', '#', or the name of a parameter such as utm_campaign; null means it wasn't there.
  function urlDiff(from, to) {
    const a = splitUrl(from), b = splitUrl(to), out = [];
    const page = s => s || '/';
    if (a.site !== b.site && page(a.page) !== page(b.page)) out.push({ part: 'address', from: a.site + a.page, to: b.site + b.page });
    else if (a.site !== b.site) out.push({ part: 'site', from: a.site, to: b.site });
    else if (page(a.page) !== page(b.page)) out.push({ part: 'page', from: a.page, to: b.page });
    for (const k of new Set([...a.query.keys(), ...b.query.keys()])) {
      const x = a.query.has(k) ? a.query.get(k) : null, y = b.query.has(k) ? b.query.get(k) : null;
      if (x !== y) out.push({ part: k, from: x, to: y });
    }
    if (a.spot !== b.spot) out.push({ part: '#', from: a.spot || null, to: b.spot || null });
    return out;
  }

  // Pairs up two lists step by step: exact matches in order first, then each looser rule,
  // then (unless `strict`) whatever sits alone in the same spot. Returns { pairs, onlyA, onlyB }.
  function pairUp(A, B, exact, rules, strict) {
    const pairs = match(A.map(exact), B.map(exact));
    const spot = (k, side) => { let n = 0; for (const p of pairs) if (p[side] < k) n++; return n; };
    let onlyA = A.map((x, i) => i).filter(i => !pairs.some(p => p[0] === i));
    let onlyB = B.map((x, j) => j).filter(j => !pairs.some(p => p[1] === j));
    const spotA = new Map(onlyA.map(i => [i, spot(i, 0)])), spotB = new Map(onlyB.map(j => [j, spot(j, 1)]));
    const take = (i, j) => { pairs.push([i, j]); onlyA = onlyA.filter(x => x !== i); onlyB = onlyB.filter(x => x !== j); };
    for (const rule of rules) {
      for (const near of [true, false]) {
        for (const i of onlyA.slice()) {
          const k = rule(A[i]);
          if (!k) continue;
          const j = onlyB.find(x => rule(B[x]) === k && (!near || spotA.get(i) === spotB.get(x)));
          if (j !== undefined) take(i, j);
        }
      }
    }
    for (const s of strict ? [] : new Set(spotA.values())) {
      const x = onlyA.filter(i => spotA.get(i) === s), y = onlyB.filter(j => spotB.get(j) === s);
      if (x.length === y.length) x.forEach((i, k) => take(i, y[k]));
    }
    return { pairs: pairs.sort((x, y) => x[1] - y[1]), onlyA, onlyB };
  }

  const fold = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

  // Links: [{ ref, label, href, outlook, on }], where `on` says which unchanged words the link
  // is on: [first, last], or null. Links whose addresses changed the same way (all moved to a
  // new campaign code, say) come back as one card.
  function diffLinks(A, B) {
    const cards = [], groups = new Map();
    const on = l => (l.on ? l.on.join('-') : '');
    for (const outlook of [false, true]) {
      const a = A.filter(l => !!l.outlook === outlook), b = B.filter(l => !!l.outlook === outlook);
      const what = l => fold(l.label) + '\n' + l.href;
      const r = pairUp(a, b, l => what(l) + '\n' + on(l), [l => l.on && 'from ' + l.on[0], l => l.on && 'to ' + l.on[1], what, l => fold(l.label), l => l.href]);
      for (const [i, j] of r.pairs) {
        const parts = a[i].href === b[j].href ? [] : urlDiff(a[i].href, b[j].href);
        if (on(a[i]) !== on(b[j]) && fold(a[i].label) !== fold(b[j].label)) parts.unshift({ part: 'link text', from: a[i].label, to: b[j].label });
        if (!parts.length) continue;
        const key = JSON.stringify(parts);
        if (!groups.has(key)) { const g = { type: 'changed', parts, items: [] }; groups.set(key, g); cards.push(g); }
        groups.get(key).items.push({ before: a[i], after: b[j] });
      }
      r.onlyA.forEach(i => cards.push({ type: 'removed', parts: [], items: [{ before: a[i], after: null }] }));
      r.onlyB.forEach(j => cards.push({ type: 'added', parts: [], items: [{ before: null, after: b[j] }] }));
    }
    return bySite(cards);
  }

  // When several links move from one website to another, for example to a tracking
  // domain, each has its own new address but it's still one change.
  function bySite(cards) {
    const moves = new Map();
    const move = c => {
      const it = c.items[0];
      if (c.type !== 'changed' || c.parts[0].part === 'link text') return '';
      const from = splitUrl(it.before.href).site, to = splitUrl(it.after.href).site;
      return from && to && from !== to ? from + ' ' + to : '';
    };
    cards.forEach(c => { const k = move(c); if (k) moves.set(k, (moves.get(k) || []).concat(c)); });
    const out = [];
    for (const c of cards) {
      const group = moves.get(move(c)) || [];
      if (group.length < 3) { out.push(c); continue; }
      if (group[0] !== c) continue;
      const it = c.items[0];
      out.push({ type: 'changed', each: true, parts: [{ part: 'site', from: splitUrl(it.before.href).site, to: splitUrl(it.after.href).site }], items: group.flatMap(g => g.items) });
    }
    return out;
  }

  /* ── Differences in pictures ────────────────────────────────────────── */

  const fileName = src => {
    const s = String(src || '').split(/[?#]/)[0];
    return /^(data|cid):/i.test(s) ? '' : s.slice(s.lastIndexOf('/') + 1);
  };

  // Which pictures aren't where they were: another place among the words, or another order.
  function movedPictures(pairs, a, b) {
    const known = pairs.filter(([i, j]) => a[i].rank !== undefined && b[j].rank !== undefined);
    const out = new Set(known.filter(([i, j]) => a[i].rank !== b[j].rank));
    const stay = known.filter(p => !out.has(p)).sort((x, y) => x[1] - y[1]);
    const inOrder = new Set(match(stay.map(p => p[0]).sort((x, y) => x - y).map(String), stay.map(p => String(p[0]))).map(m => stay[m[1]]));
    stay.forEach(p => { if (!inOrder.has(p)) out.add(p); });
    return out;
  }

  // Pictures: [{ ref, kind: 'image' | 'background', src, name, alt, size, hash, pixel, remote, hidden, rank }].
  // hash is set when the file itself is here (from the zip or the email); a picture on the
  // web can only be compared by its address. rank (optional) is how many unchanged words come
  // before it. paired(old, new) is called for each picture that's in both.
  function diffPictures(A, B, paired) {
    const real = l => l.filter(p => !p.pixel);
    const a = real(A), b = real(B), cards = [], groups = new Map();
    const same = p => p.kind + (p.hash || p.src) + '\n' + (p.alt || '');
    const r = pairUp(a, b, p => same(p) + '\n' + p.rank,
      [same, p => p.hash && p.kind + p.hash, p => p.src && p.kind + p.src, p => p.name && p.kind + fold(p.name), p => p.alt && p.kind + fold(p.alt), p => p.hash || p.src]);
    const add = (key, card, item) => {
      if (!groups.has(key)) { card.items = []; groups.set(key, card); cards.push(card); }
      groups.get(key).items.push(item);
    };
    const moved = movedPictures(r.pairs, a, b);
    for (const pair of r.pairs) {
      const [i, j] = pair, x = a[i], y = b[j], item = { before: x, after: y };
      const facts = [];
      if (paired) paired(x, y);
      if (x.kind !== y.kind) facts.push({ what: 'kind', from: x.kind, to: y.kind }); // a background has no alt text or size
      else {
        if (x.alt !== y.alt) facts.push({ what: 'alt', from: x.alt, to: y.alt });
        if (x.size !== y.size) facts.push({ what: 'size', from: x.size, to: y.size });
      }
      let picture = '';
      if (x.hash && y.hash) picture = x.hash !== y.hash ? 'replaced' : x.src !== y.src && x.name !== y.name ? 'renamed' : '';
      else if (x.src !== y.src) picture = x.remote && y.remote ? 'address' : y.remote ? 'hosted' : x.remote ? 'local' : 'path';
      else if (!x.hash !== !y.hash) picture = y.hash ? 'found' : 'lost';
      if ((x.hidden || '') !== (y.hidden || '')) facts.push({ what: 'shown', from: x.hidden || '', to: y.hidden || '' });
      if (moved.has(pair)) {
        if (!picture && !facts.length) { add(JSON.stringify(['moved', x.rank, y.rank, x.rank === y.rank ? j : '']), { type: 'moved', picture: '', facts: [], parts: [] }, item); continue; }
        facts.push({ what: 'moved' });
      }
      if (!picture && !facts.length) continue;
      const card = { type: 'changed', picture, facts, parts: picture === 'address' ? urlDiff(x.src, y.src) : [] };
      // A new web address for every picture is one change, not twenty.
      const folder = s => s.slice(0, s.lastIndexOf('/') + 1);
      const key = picture === 'hosted' || picture === 'local' ? [picture, folder(x.src), folder(y.src), facts.length ? j : '']
        : picture === 'address' && x.name === y.name ? [picture, folder(x.src), folder(y.src), JSON.stringify(facts), JSON.stringify(card.parts.filter(p => !/^(address|page)$/.test(p.part)))]
          : [picture, x.src, y.src, JSON.stringify(facts)];
      add(JSON.stringify(key), card, item);
    }
    r.onlyA.forEach(i => add('-' + a[i].kind + a[i].src, { type: 'removed', picture: '', facts: [], parts: [] }, { before: a[i], after: null }));
    r.onlyB.forEach(j => add('+' + b[j].kind + b[j].src, { type: 'added', picture: '', facts: [], parts: [] }, { before: null, after: b[j] }));
    return cards;
  }

  /**
   * Two pictures drawn at the same size, as RGBA bytes: did the picture change, or was the
   * file only saved again? Saving a JPEG shifts nearly every pixel a little, so the pictures
   * are compared as averages over 4-pixel squares, and what counts is what stands out from
   * that noise. Returns { look, box }, with look one of
   *   'identical'  every pixel is the same
   *   'close'      nothing stands out, though a changed digit in small type can hide in the noise
   *   'part'       box says where: [left, top, right, bottom], from 0 to 1
   *   'different'
   */
  function pixelDiff(a, b, w, h) {
    const N = 4, BIG = 12, cols = Math.ceil(w / N), rows = Math.ceil(h / N);
    const sums = new Float64Array(cols * rows * 4), sizes = new Uint32Array(cols * rows);
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        const c = Math.floor(y / N) * cols + Math.floor(x / N), aa = a[i + 3], ab = b[i + 3];
        sizes[c]++;
        for (let k = 0; k < 3; k++) sums[c * 4 + k] += (a[i + k] * aa - b[i + k] * ab) / 255;
        sums[c * 4 + 3] += aa - ab;
      }
    }
    // How far apart two squares are, on black or on white, whichever shows more.
    const far = (s, o, n) => Math.max(...[0, 1, 2].map(k => Math.max(Math.abs(s[o + k]), Math.abs(s[o + k] - s[o + 3])))) / n;
    const cells = Array.from(sizes, (n, c) => far(sums, c * 4, n));
    const touched = cells.filter(v => v > 0).length;
    if (!touched) return { look: 'identical', box: null };

    // A saved-again file differs a little all over. If hardly anything differs, that's an edit.
    const noise = [...cells].sort((x, y) => y - x)[Math.min(cells.length - 1, Math.max(12, Math.ceil(cells.length * 0.003)))];
    const limit = touched < cells.length * 0.01 ? 0 : Math.min(30, Math.max(10, noise * 1.8));
    const hits = cells.map(v => v > limit);
    // Larger squares average the noise away, so a slightly different color still shows.
    for (let y = 0; y < rows; y += BIG) {
      for (let x = 0; x < cols; x += BIG) {
        const s = [0, 0, 0, 0], list = [];
        let n = 0;
        for (let yy = y; yy < Math.min(rows, y + BIG); yy++) for (let xx = x; xx < Math.min(cols, x + BIG); xx++) { const c = yy * cols + xx; list.push(c); n += sizes[c]; for (let k = 0; k < 4; k++) s[k] += sums[c * 4 + k]; }
        if (far(s, 0, n) > 5) list.forEach(c => { if (cells[c] > 5) hits[c] = true; });
      }
    }
    let x0 = cols, y0 = rows, x1 = -1, y1 = -1;
    hits.forEach((hit, c) => {
      if (!hit) return;
      const x = c % cols, y = Math.floor(c / cols);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    });
    if (x1 < 0) return { look: 'close', box: null };
    const box = [x0 * N / w, y0 * N / h, Math.min(1, (x1 + 1) * N / w), Math.min(1, (y1 + 1) * N / h)];
    return (box[2] - box[0]) * (box[3] - box[1]) < 0.6 ? { look: 'part', box } : { look: 'different', box: null };
  }

  /* ── Differences in layout and style ────────────────────────────────── */

  // The same value written another way: #FFF and #ffffff, 0px and 0, "Open Sans" and 'Open Sans'.
  const hex = n => ('0' + (+n).toString(16)).slice(-2);
  const canon = v => (v == null ? '' : v.toLowerCase().replace(/["']/g, '').replace(/\s*([,/])\s*/g, '$1')
    .replace(/\brgb\((\d{1,3}),(\d{1,3}),(\d{1,3})\)/g, (m, r, g, b) => '#' + hex(r) + hex(g) + hex(b))
    .replace(/\bwhite\b/g, '#ffffff').replace(/\bblack\b/g, '#000000')
    .replace(/#([0-9a-f])([0-9a-f])([0-9a-f])(?![0-9a-f])/g, '#$1$1$2$2$3$3')
    .replace(/(^|[\s,(])0(?:px|pt|em|rem|%)(?![\w.])/g, '$10'));

  // Two sets of styles or attributes: what changed, as [{ name, from, to }].
  function propDiff(a, b) {
    const out = [];
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const x = k in a ? a[k] : null, y = k in b ? b[k] : null;
      if ((x === null) !== (y === null) || canon(x) !== canon(y)) out.push({ name: k, from: x, to: y });
    }
    return out;
  }

  // Tags that look the same apart from what `look` already says: <b> and <span>, <h2> and <p>.
  const INLINE = /^(span|font|b|strong|i|em|u|s|strike|del|ins|sup|sub|small|big|code|tt|kbd|samp|mark|cite|q|bdo|abbr|label)$/;
  const kindOf = tag => (INLINE.test(tag) ? 'span' : /^(section|article|header|footer|main|nav|aside|figure|figcaption|address)$/.test(tag) ? 'div'
    : /^h[1-6]$/.test(tag) ? 'p' : /^[uo]l$/.test(tag) ? 'list' : tag);
  const LOOKS = /^(font-weight|font-style|text-decoration|text-decoration-line|vertical-align)$/; // part of `look`

  /**
   * What's different about how things are set: A and B are results of read(), t comes from
   * followWords(), and pictures lists [old, new] pairs that are in both. For everything that's
   * in both versions, the elements around it are compared from the outside in. The same change
   * in many places is one card: { kind, parts: [{ name, from, to }], items: [{ before, after }] }.
   *   kind 'element'  styles or attributes changed, or there's an extra element around it
   *        'spacing'  an empty element came or went
   *        'break'    the line or paragraph breaks somewhere else
   *        'rule'     a rule in the stylesheet
   */
  function diffStyles(A, B, t, pictures) {
    const cards = [], groups = new Map();
    const add = (kind, parts, item) => {
      const key = JSON.stringify([kind, parts]);
      if (!groups.has(key)) { const c = { type: 'changed', kind, parts, items: [] }; groups.set(key, c); cards.push(c); }
      groups.get(key).items.push(item);
    };
    // A class or id only matters if a rule in either version uses it.
    const selectors = A.rules.concat(B.rules).map(r => r.selector);
    const inCss = new Set(selectors.flatMap(x => x.match(/[.#][\w-]+/g) || [])), byAttribute = selectors.some(x => /\[\s*(?:class|id)\b/i.test(x));
    const styled = list => list.map(e => {
      if (byAttribute || (!e.props.class && !e.props.id)) return e;
      const props = Object.assign({}, e.props);
      for (const [k, mark] of [['class', '.'], ['id', '#']]) {
        if (!(k in props)) continue;
        props[k] = props[k].split(' ').filter(c => inCss.has(mark + c)).join(' ');
        if (!props[k]) delete props[k];
      }
      return Object.assign({}, e, { props });
    });
    const ea = styled(A.elements), eb = styled(B.elements);
    const idOf = e => kindOf(e.tag) + JSON.stringify(Object.keys(e.props).sort().map(k => [k, canon(e.props[k])]));
    const idsA = ea.map(idOf), idsB = eb.map(idOf);
    const around = (list, i) => { const out = []; for (; i >= 0; i = list[i].parent) out.push(i); return out.reverse(); };
    const done = new Set();

    // The elements around the same thing in both versions, down to and including x and y.
    function compareAround(x, y, look, skip) {
      const key = x + ' ' + y;
      if (done.has(key)) return;
      done.add(key);
      const a = around(ea, x), b = around(eb, y);
      const useful = parts => parts.filter(p => !(skip && skip.test(p.name)) && !(LOOKS.test(p.name) && (look || p.from === null || p.to === null)));
      const report = (i, j, parts) => {
        const once = i + '~' + j;
        if (!parts.length || done.has(once)) return;
        done.add(once);
        add('element', parts, { before: ea[i < 0 ? x : i], after: eb[j < 0 ? y : j] });
      };
      const inGap = (a0, a1, b0, b1) => {
        const onlyA = a.slice(a0, a1), onlyB = b.slice(b0, b1);
        const near = match(onlyA.map(i => kindOf(ea[i].tag)), onlyB.map(j => kindOf(eb[j].tag)));
        near.forEach(([i, j]) => report(onlyA[i], onlyB[j], useful(propDiff(ea[onlyA[i]].props, eb[onlyB[j]].props))));
        const left = (list, side) => list.filter((e, k) => !near.some(p => p[side] === k));
        const la = left(onlyA, 0), lb = left(onlyB, 1);
        const plain = tag => /^(p|h[1-6]|li|[uo]l|tr|tbody|thead|tfoot|a)$/.test(tag) || INLINE.test(tag);
        if (la.length === 1 && lb.length === 1) {
          const from = ea[la[0]], to = eb[lb[0]], parts = useful(propDiff(from.props, to.props));
          report(la[0], lb[0], plain(from.tag) && plain(to.tag) ? parts : [{ name: 'tag', from: from.tag, to: to.tag }].concat(parts));
          return;
        }
        const extra = e => (e.tag === 'a' ? [] : useful(propDiff({}, e.props)).concat(e.tag === 'p' && !('margin' in e.props) ? [{ name: 'tag', from: null, to: 'p' }] : e.tag === 'center' ? [{ name: 'align', from: null, to: 'center' }] : []));
        la.forEach(i => report(i, -1, extra(ea[i]).map(q => ({ name: q.name, from: q.to, to: null }))));
        lb.forEach(j => report(-1, j, extra(eb[j])));
      };
      let a0 = 0, b0 = 0;
      for (const [i, j] of match(a.map(i => idsA[i]), b.map(j => idsB[j])).concat([[a.length, b.length]])) {
        if (a0 < i || b0 < j) inGap(a0, i, b0, j);
        a0 = i + 1; b0 = j + 1;
      }
    }
    for (const [i, j] of t.same.concat(t.more)) compareAround(t.a[i].el, t.b[j].el, t.a[i].look !== t.b[j].look);
    for (const [x, y] of pictures) if (x.el >= 0 && y.el >= 0) compareAround(x.el, y.el, false, x.size !== y.size ? /^(width|height)$/ : null);

    // Empty elements: spacers, dividers, empty cells. Those in a section that came or went belong to it.
    const empty = (list, ids, rank, fresh) => list.map((e, i) => ({ e, i, id: ids[i], rank: rank(e.from) }))
      .filter(x => x.e.bare).map(x => Object.assign(x, { inNew: fresh.has(x.e.from - 1) || fresh.has(x.e.from) }));
    const xa = empty(ea, idsA, t.rankA, t.newA), xb = empty(eb, idsB, t.rankB, t.newB);
    const r = pairUp(xa, xb, x => x.id + x.rank, [x => kindOf(x.e.tag) + ' ' + x.rank], true);
    r.pairs.forEach(([i, j]) => compareAround(xa[i].i, xb[j].i, false));
    const pictured = side => new Set(side.pictures.map(p => p.el)), inPicA = pictured(A), inPicB = pictured(B); // listed as pictures
    r.onlyA.forEach(i => { if (!xa[i].inNew && !inPicA.has(xa[i].i)) add('spacing', [{ name: 'empty', from: xa[i].e.bare, to: null }], { before: xa[i].e, after: null }); });
    r.onlyB.forEach(j => { if (!xb[j].inNew && !inPicB.has(xb[j].i)) add('spacing', [{ name: 'empty', from: null, to: xb[j].e.bare }], { before: null, after: xb[j].e }); });

    // Two words in a row that now have a line break between them, or no longer do.
    const gapOf = (words, i) => (words[i].b !== words[i - 1].b ? 'block' : words[i].br ? 'br' : '');
    t.same.forEach(([i, j], n) => {
      const prev = t.same[n - 1];
      if (!prev || prev[0] !== i - 1 || prev[1] !== j - 1 || unseen(t.a[i], t.b[j])) return;
      const from = gapOf(t.a, i), to = gapOf(t.b, j);
      if (from === to) return;
      const label = phrase(t.b.slice(j, j + 40).filter(w => w.b === t.b[j].b), 6);
      add('break', [{ name: 'break', from, to }], { before: Object.assign({}, ea[t.a[i].el], { label }), after: Object.assign({}, eb[t.b[j].el], { label }) });
    });

    const byName = list => {
      const out = new Map();
      list.forEach(r => { let k = r.media + '{' + r.selector, n = 1; while (out.has(k)) k = `${r.media}{${r.selector}#${++n}`; out.set(k, r); });
      return out;
    };
    const ra = byName(A.rules), rb = byName(B.rules);
    for (const k of new Set([...rb.keys(), ...ra.keys()])) {
      const x = ra.get(k), y = rb.get(k), parts = propDiff(x ? x.props : {}, y ? y.props : {});
      if (parts.length) add('rule', parts, { before: x || null, after: y || null });
    }
    return cards;
  }

  const breakText = p => ({
    ' br': 'line break added before it', 'br ': 'line break before it removed', ' block': 'now starts a new paragraph', 'block ': 'no longer starts a new paragraph',
    'br block': 'now a new paragraph, not just a new line', 'block br': 'now just a new line, not a new paragraph',
  }[p.from + ' ' + p.to]);
  // "td 24" → "empty cell (24)"
  const emptyText = s => {
    const [tag, ...size] = s.split(' ');
    return ({ td: 'empty cell', th: 'empty cell', hr: 'divider line', p: 'empty paragraph', video: 'video' }[tag] || `empty <${tag}>`) + (size.length ? ` (${size.join(' ')})` : '');
  };

  /* ── The whole comparison ───────────────────────────────────────────── */

  const RANK = { error: 3, warn: 2, info: 1, pass: 0 };

  function diffChecks(A, B) {
    const out = { fixed: [], fresh: [], open: [] };
    const a = new Map(A.map(c => [c.id, c])), b = new Map(B.map(c => [c.id, c]));
    for (const id of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(id), y = b.get(id), was = x ? RANK[x.level] : 0, is = y ? RANK[y.level] : 0;
      if (was >= 2 && is < 2) out.fixed.push(x);
      else if (is >= 2 && was < 2) out.fresh.push(y);
      else if (is >= 2) out.open.push(y);
    }
    return out;
  }

  // For each block of text, and for the end: the pictures between it and the block before.
  function picturesBefore(side) {
    const out = side.blocks.concat(null).map(() => []);
    let n = 0;
    const starts = side.blocks.map(bl => (n += bl.words.length) - bl.words.length);
    side.pictures.forEach(p => {
      if (p.pixel || p.at === undefined) return;
      const b = starts.findIndex(at => at >= p.at);
      out[b < 0 ? starts.length : b].push(fold(p.name || p.alt || p.src));
    });
    return out;
  }

  // Takes two results of read(), oldest first.
  function diff(A, B) {
    const inbox = [];
    // An HTML file has a title but no subject or sender, so those only compare with their own kind.
    const fields = A.sent !== B.sent ? [] : A.sent ? [['subject', 'Subject'], ['from', 'From']] : [['subject', 'Title']];
    for (const [k, label] of fields) {
      if (A[k] === B[k]) continue;
      const runs = diffText([{ words: wordsIn(A[k] || ''), hidden: '' }], [{ words: wordsIn(B[k] || ''), hidden: '' }]).cards;
      if (runs.length) inbox.push({ label, lines: runs.flatMap(c => c.lines) });
    }
    const text = diffText(A.blocks, B.blocks, picturesBefore(A), picturesBefore(B));
    const t = followWords(A.blocks, B.blocks, text.cards);
    text.cards.push(...diffShown(t));
    // Hidden text at the very start is the preheader. It shows in the inbox, not in the email.
    const [preA, preB] = [A, B].map(side => Math.max(0, side.blocks.findIndex(b => b.hidden !== 'hidden')));
    const isPreheader = c => /^(changed|added|removed)$/.test(c.type) && c.before.every(([b]) => b < preA) && c.after.every(([b]) => b < preB);
    text.cards.filter(isPreheader).forEach(c => inbox.push({ label: 'Preview text', lines: c.lines }));
    text.cards = text.cards.filter(c => !isPreheader(c));
    const plain = A.plain && B.plain ? diffText(A.plain, B.plain).cards : [];
    // A zip's fonts and a sent email's attachments have nothing to do with each other.
    const [fa, fb] = A.zip === B.zip ? [A.files, B.files] : [[], []];
    const files = pairUp(fa, fb, f => f.name + f.hash, [f => fold(f.name)]);
    const attached = files.pairs.filter(([i, j]) => fa[i].hash !== fb[j].hash).map(([, j]) => ({ type: 'changed', name: fb[j].name }))
      .concat(files.onlyA.map(i => ({ type: 'removed', name: fa[i].name })), files.onlyB.map(j => ({ type: 'added', name: fb[j].name })));
    const words = bl => new Set(bl.flatMap(b => b.words.map(w => w.s.toLowerCase())).filter(isWordy));
    const wa = words(A.blocks), wb = words(B.blocks), shared = [...wa].filter(w => wb.has(w)).length;
    const onWords = (links, rank) => links.map(l => Object.assign({}, l, { on: l.from === undefined || rank(l.from) === rank(l.to) ? null : [rank(l.from), rank(l.to) - 1] }));
    const placed = (pictures, rank) => pictures.map(p => Object.assign({}, p, { rank: p.at === undefined ? undefined : rank(p.at) }));
    const inBoth = [];
    const d = {
      inbox, text: text.cards, pairs: text.pairs, plain, attached, zip: B.zip,
      looks: diffLooks(t),
      links: diffLinks(onWords(A.links, t.rankA), onWords(B.links, t.rankB)),
      pictures: diffPictures(placed(A.pictures, t.rankA), placed(B.pictures, t.rankB), (x, y) => inBoth.push([x, y])),
      styles: diffStyles(A, B, t, inBoth),
      outlook: A.outlook === B.outlook ? 0 : 1,
      checks: diffChecks(A.checks, B.checks),
      onWeb: B.pictures.filter(p => p.remote && !p.pixel && A.pictures.some(q => q.src === p.src)).length,
      sameCode: A.code === B.code,
      alike: wa.size || wb.size ? shared / Math.max(1, Math.min(wa.size, wb.size)) : 1,
    };
    // The plain-text part repeats the same words, so its changes aren't counted again.
    // What matters is one that was forgotten.
    d.plainForgotten = !!(A.plain && B.plain && !d.plain.length && d.text.some(c => c.hidden !== 'hidden' && !/^(moved|shown)$/.test(c.type)));
    d.count = d.inbox.length + d.text.length + d.looks.length + d.links.length + d.pictures.length + d.attached.length;
    return d;
  }

  /* ── Reading a version (browser only) ───────────────────────────────── */

  const noUrls = v => v.replace(/url\((?:[^()"']|"[^"]*"|'[^']*')*\)/gi, 'url(…)');
  const squash = v => v.trim().replace(/\s+/g, ' ');

  // Attributes that change how something looks or plays. Addresses and alt text are compared as
  // links and pictures, and the rest (role, id, tracking codes) can't be seen.
  const SHOWS = new RegExp('^(?:align|valign|bgcolor|color|face|size|width|height|border|bordercolor|cellpadding|cellspacing|rowspan|colspan|nowrap|' +
    'hspace|vspace|class|id|dir|hidden|title|type|start|value|reversed|frame|rules|clear|noshade|span|src|srcset|sizes|poster|controls|autoplay|loop|muted|placeholder)$');

  // How an element's words are set, as far as its own HTML says: "bold, superscript".
  function lookReader() {
    const known = new Map();
    const NAMES = { small: 'small print', big: 'large', code: 'monospace', tt: 'monospace', kbd: 'monospace', samp: 'monospace', pre: 'monospace', mark: 'highlighted' };
    function of(el) {
      if (!el || el.nodeType !== 1 || el.nodeName === 'BODY') return {};
      if (known.has(el)) return known.get(el);
      const l = Object.assign({}, of(el.parentElement)), tag = el.nodeName.toLowerCase();
      if (/^(b|strong)$/.test(tag)) l.weight = 'bold';
      if (/^(i|em|cite)$/.test(tag)) l.slant = 'italic';
      if (/^(u|ins)$/.test(tag)) l.under = 'underlined';
      if (/^(s|strike|del)$/.test(tag)) l.strike = 'struck through';
      if (/^su[bp]$/.test(tag)) l.raised = tag === 'sup' ? 'superscript' : 'subscript';
      if (/^h[1-6]$/.test(tag)) l.heading = 'a level ' + tag[1] + ' heading';
      if (/^[uo]l$/.test(tag)) l.list = tag === 'ul' ? 'in a bulleted list' : 'in a numbered list';
      if (NAMES[tag]) l.type = NAMES[tag];
      for (const [k, value] of Refs.declarations(el.getAttribute('style'))) {
        const v = value.toLowerCase(), font = k === 'font' ? ' ' + v.split(/\d*\.?\d+(?:px|pt|em|rem|%)/)[0] : '';
        if (k === 'font-weight' || font) l.weight = /^(bold|bolder|[6-9]00)$/.test(v) || /\s(bold|bolder|[6-9]00)\b/.test(font) ? 'bold' : '';
        if (k === 'font-style' || font) l.slant = /^(italic|oblique)/.test(v) || /\s(italic|oblique)\b/.test(font) ? 'italic' : '';
        if (/^text-decoration(-line)?$/.test(k) && tag !== 'a') {
          if (/underline/.test(v)) l.under = 'underlined';
          if (/line-through/.test(v)) l.strike = 'struck through';
          if (v === 'none') { if (/^(u|ins)$/.test(tag)) l.under = ''; if (/^(s|strike|del)$/.test(tag)) l.strike = ''; }
        }
        if (k === 'vertical-align' && /^su(b|per)$/.test(v)) l.raised = v === 'super' ? 'superscript' : 'subscript';
      }
      known.set(el, l);
      return l;
    }
    return el => { const l = of(el); return [l.weight, l.slant, l.under, l.strike, l.raised, l.type, l.heading, l.list].filter(Boolean).join(', '); };
  }

  /**
   * msg: parsed message, a: Inspect.analyze(msg), checks: its checks,
   * file(src) → { data, name } for a picture that's in the zip or the email, or null,
   * hash(data) → a string that identifies those bytes.
   * Places (from, to, at) count words from the start of the email.
   */
  function read(msg, a, checks, file, hash) {
    const css = msg.bundle && msg.bundle.css ? msg.bundle.css : '';
    const html = a.hasHtml ? msg.html : Inspect.textToHtml(msg.text || '');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const vis = Inspect.visibility(doc, css);

    const sheet = [...doc.querySelectorAll('style')].map(s => s.textContent).join('\n') + '\n' + css;
    const rules = Refs.cssRules(sheet).map(r => ({
      media: r.media, selector: r.selector.replace(/\s*,\s*/g, ', '),
      props: r.body ? { '': noUrls(r.body) } : Object.fromEntries(r.decls.map(([k, v]) => [k, noUrls(v)])),
    }));
    doc.querySelectorAll('link[rel~="stylesheet" i][href]').forEach(l => {
      if (!Refs.isLocalRef(l.getAttribute('href'))) rules.push({ media: '', selector: 'Linked stylesheet', props: { address: l.getAttribute('href').trim() } });
    });

    const body = doc.body || doc.documentElement;
    const all = [body].concat(Inspect.elementsOf.any(doc)), place = new Map(all.map((el, i) => [el, i]));
    const found = textBlocks(doc, vis), look = lookReader();
    const blocks = found.map(({ words, hidden, nodes }) => ({
      hidden,
      words: words.map((w, k) => { const el = nodes[w.from].parentElement; return { s: w.s, gap: w.gap || !k, br: !!w.br, look: look(el), el: place.get(el) || 0 }; }),
    }));

    // How many words come before each element, and how many after its last one.
    const flat = blocks.flatMap(b => b.words), startIn = new Map(), span = new Map();
    found.forEach(b => b.words.forEach(w => startIn.set(b.nodes[w.from], (startIn.get(b.nodes[w.from]) || 0) + 1)));
    let n = 0;
    (function walk(el) {
      const from = n;
      for (const c of el.childNodes) { if (c.nodeType === 3) n += startIn.get(c) || 0; else if (c.nodeType === 1) walk(c); }
      span.set(el, { from, to: n });
    })(body);

    const linkEls = Inspect.elementsOf.link(doc);
    const links = a.links.map(l => Object.assign({ ref: 'link:' + l.i, href: l.href, label: l.text || (l.hasImage ? l.imgAlt || 'Image' : ''), image: l.hasImage && !l.text }, span.get(linkEls[l.i])))
      .concat(a.outlook.links.map(l => ({ ref: l.pair >= 0 ? 'link:' + l.pair : '', href: l.href, label: l.text || (a.links[l.pair] || {}).text || '', outlook: true })));

    const picture = (ref, kind, p, size, el) => {
      const f = /^(cid|relative)$/.test(p.scheme) ? file(p.src) : null;
      const data = p.scheme === 'data';
      return {
        ref, kind, src: p.src, name: f ? fileName(f.name) || f.name : fileName(p.src), alt: p.alt === undefined ? '' : p.alt, size,
        hash: f && f.data ? hash(f.data) : data ? p.src : '', bytes: f && f.data ? f.data.length : 0, file: f ? f.index : -1,
        pixel: !!p.pixel, remote: /^https?$/.test(p.scheme), scheme: p.scheme, hidden: p.hidden || '',
        el: place.has(el) ? place.get(el) : -1, at: span.has(el) ? span.get(el).from : undefined,
      };
    };
    const imageEls = Inspect.elementsOf.image(doc), bgEls = Inspect.elementsOf.bg(doc);
    const pictures = a.images.map(p => picture('image:' + p.i, 'image', p, p.width || p.height ? `${p.width || 'auto'} × ${p.height || 'auto'}` : '', imageEls[p.i]))
      .concat(a.backgrounds.map(p => picture(p.el >= 0 ? 'bg:' + p.el : '', 'background', p, '', bgEls[p.el])))
      .sort((x, y) => (x.el < 0) - (y.el < 0) || x.el - y.el); // as they come in the email

    const elements = all.map((el, i) => {
      const tag = el.nodeName.toLowerCase(), { from, to } = span.get(el) || { from: 0, to: 0 }, props = {};
      for (const at of el.attributes) {
        if (!SHOWS.test(at.name) || (tag === 'img' && at.name === 'src')) continue;
        const v = squash(at.value);
        props[at.name] = at.name === 'srcset' ? v.replace(/[^\s,]*\//g, '') : v; // file names, wherever they're hosted
      }
      const attrs = new Set(Object.keys(props));
      for (const [k, v] of Refs.declarations(el.getAttribute('style'))) props[attrs.has(k) ? k + ' (style)' : k] = noUrls(v);
      const empty = !el.firstElementChild && !/^(img|a|br|area|param|source|track)$/.test(tag) && vis.box(el) !== 'hidden' &&
        (!INLINE.test(tag) || Object.keys(props).length > 0) && !Inspect.stripInvisible((el.textContent || '').replace(/[\s\u00a0]+/g, ''));
      const size = props.height || props['line-height'] || props.width || '';
      return {
        ref: i ? 'any:' + (i - 1) : 'body', tag, props, parent: i ? place.get(el.parentElement) || 0 : -1, from, to,
        label: tag === 'img' ? el.getAttribute('alt') || fileName(el.getAttribute('src')) : phrase(flat.slice(from, to)),
        prev: joinWords(flat.slice(Math.max(0, from - 5), from)), bare: empty ? tag + (size ? ' ' + size : '') : '',
      };
    });

    const mso = [];
    const w = doc.createTreeWalker(doc, 128 /* SHOW_COMMENT */);
    for (let c = w.nextNode(); c; c = w.nextNode()) mso.push(Refs.outlookCode(c.nodeValue).replace(/\s(href|src)\s*=\s*("[^"]*"|'[^']*')/gi, '').replace(/\s+/g, ' '));

    // In a zip, fonts and other files the email uses; in a sent email, its attachments.
    const extra = msg.bundle ? msg.attachments.filter(f => msg.bundle.used.includes(f.path) && !/^image\/|css|html/.test(f.mime)) : msg.attachments.filter(f => !f.inline && !f.contentId);
    return {
      sent: msg.kind !== 'html', zip: !!msg.bundle, subject: msg.untitled ? '' : msg.subject || '', from: msg.from && msg.from[0] ? [msg.from[0].name, msg.from[0].address].filter(Boolean).join(' · ') : '',
      blocks, links, pictures, elements, rules,
      outlook: mso.filter(Boolean).join('\n'), checks, code: html.replace(/\s+/g, ' ').replace(/>\s+</g, '><').trim() + css,
      plain: a.hasHtml && a.hasPlainText ? msg.text.split(/\r?\n/).map(l => ({ words: wordsIn(l), hidden: '' })).filter(b => b.words.length) : null,
      files: extra.filter(f => f.data).map(f => ({ name: f.name, hash: hash(f.data) })),
    };
  }

  /* ── The differences as text ────────────────────────────────────────── */

  const quote = s => `“${s}”`;
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  // "Save [20% → 25%] on your order"
  function lineText(parts) {
    let out = '';
    parts.forEach((p, i) => {
      const t = p.text.trim(), sp = /^\s/.test(p.text) ? ' ' : '';
      if (p.op === '-') out += sp + (parts[i + 1] && parts[i + 1].op === '+' ? `[${t} → ` : `[removed: ${t}]`);
      else if (p.op === '+') out += parts[i - 1] && parts[i - 1].op === '-' ? `${t}]` : `${sp}[added: ${t}]`;
      else out += p.text;
    });
    return out.trim();
  }

  function partText(p) {
    const name = { address: '', site: '', page: '', '#': '# ' }[p.part];
    const lead = name === undefined ? p.part + ': ' : name;
    if (p.from === null) return `${lead}${p.to || '(empty)'} added`;
    if (p.to === null) return `${lead}${p.from || '(empty)'} removed`;
    return `${lead}${p.from || '(empty)'} → ${p.to || '(empty)'}`;
  }

  const KIND = { image: 'now an image, was a background', background: 'now a background, was an image' };

  function summary(d, before, after) {
    const out = [`Changes from ${before} to ${after}`];
    const section = (title, lines) => { if (lines.length) out.push('', title, ...lines.map(l => '- ' + l)); };
    const card = c => {
      const all = c.lines.map(l => (c.type === 'changed' ? lineText(l) : l.map(p => p.text).join(''))).join(' / ');
      return { changed: '', added: 'Added: ', removed: 'Removed: ', moved: 'Moved: ', shown: shownText(c.from, c.to) + ': ' }[c.type] + cut(all, 400) + (c.hidden === 'hidden' ? ' (hidden text)' : '');
    };
    const label = l => (l.label ? quote(cut(l.label, 60)) : 'Link without text') + (l.outlook ? ' (Outlook copy)' : '');
    section('Inbox preview', d.inbox.map(x => `${x.label}: ${x.lines.map(lineText).join(' ')}`));
    section('Text', d.text.map(card));
    section('Formatting', d.looks.map(c => `${c.places.slice(0, 6).map(p => quote(cut(p.label, 60))).join(', ')}${c.places.length > 6 ? ` and ${c.places.length - 6} more` : ''}: ${lookText(c)}`));
    section('Links', d.links.map(c => {
      const it = c.items[0];
      if (c.type === 'added') return `Added: ${label(it.after)}, ${it.after.href}`;
      if (c.type === 'removed') return `Removed: ${label(it.before)}, ${it.before.href}`;
      if (c.each) return `${c.items.length} links moved: ${c.parts.map(partText).join('; ')}`;
      const names = [...new Set(c.items.map(x => label(x.after)))];
      return `${names.slice(0, 4).join(', ')}${names.length > 4 ? ` and ${names.length - 4} more` : ''}: ${c.parts.map(partText).join('; ')}`;
    }));
    section('Images', d.pictures.map(c => {
      const it = c.items[0], p = it.after || it.before;
      const name = p.name || p.alt || (p.kind === 'background' ? 'Background image' : 'Image');
      const more = c.items.length > 1 ? ` (${c.items.length} images)` : '';
      if (c.type !== 'changed') return `${{ added: 'Added', removed: 'Removed', moved: 'Moved' }[c.type]}: ${name}${more}`;
      const facts = c.facts.map(f => (f.what === 'kind' ? KIND[f.to] : f.what === 'moved' ? 'moved' : f.what === 'shown' ? shownText(f.from, f.to).toLowerCase() : f.what === 'alt' ? `alt text ${f.from === null ? '(none)' : quote(f.from)} → ${f.to === null ? '(none)' : quote(f.to)}` : `size ${f.from || 'not set'} → ${f.to || 'not set'}`));
      const pic = {
        replaced: { identical: 'file saved again, every pixel the same', close: 'file saved again, nothing stands out', part: 'part of the picture changed', different: 'different picture' }[c.look] || 'different file', renamed: `file renamed from ${it.before.name}`,
        address: 'new address', hosted: 'now hosted on the web', local: 'no longer hosted on the web', path: 'points to another file',
        found: 'the file was missing before', lost: 'the file is missing now',
      }[c.picture];
      return `${name}${more}: ${[pic].concat(facts).filter(Boolean).join('; ')}`;
    }));
    section(d.zip ? 'Other files' : 'Attachments', d.attached.map(f => ({ added: 'Added: ', removed: 'Removed: ', changed: 'New version: ' }[f.type] + f.name)));
    section('Plain-text version', d.plainForgotten ? ['Not updated: it still has the old wording.'] : d.plain.map(card));
    section('Layout and style', d.styles.slice(0, 40).map(c => {
      const it = c.items[0], x = it.after || it.before;
      const who = c.kind === 'rule' ? `${x.selector}${x.media ? ` (${x.media})` : ''}` : c.kind === 'spacing' ? (x.prev ? `After ${quote(cut(x.prev, 40))}` : 'At the top') : x.label ? quote(cut(x.label, 40)) : `<${x.tag}>`;
      const what = c.parts.map(p => (c.kind === 'break' ? breakText(p) : c.kind === 'spacing' ? (p.to ? `${emptyText(p.to)} added` : `${emptyText(p.from)} removed`) : partText({ part: p.name, from: p.from, to: p.to }))).join('; ');
      return `${who}${c.items.length > 1 ? ` and ${c.items.length - 1} more` : ''}: ${cut(what, 300)}`;
    }).concat(d.outlook ? ['Outlook-only code changed'] : [], d.styles.length > 40 ? [`${d.styles.length - 40} more`] : []));
    section('Checks', d.checks.fresh.map(c => 'New: ' + c.title).concat(d.checks.fixed.map(c => 'Fixed: ' + c.title)));
    if (out.length === 1) out.push('', d.sameCode ? 'No differences.' : 'The words, links, images and styling are the same. Only the code is different.');
    return out.join('\n');
  }

  /* ── Spotting versions of the same email ────────────────────────────── */

  // "Autumn_R2_handoff (1).zip" → { key: 'autumn handoff', round: 2 }
  function versionOf(name) {
    let round = null;
    const key = String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_\s]+/g, ' ')
      .replace(/(^|[^a-z0-9])(?:r|v|rev|ver|version|round|rnd|proof)[ .-]*(\d{1,3})(?![a-z0-9])/gi, (m, pre, n) => { round = +n; return pre + ' '; })
      .replace(/\((\d{1,3}|copy)\)|\b(?:19|20)\d\d[-. ]?[01]\d[-. ]?[0-3]\d\b|\b[01]?\d[-.][0-3]?\d[-.](?:19|20)?\d\d\b/gi, ' ')
      .replace(/\b(?:final|latest|updated?|copy|draft|approved)\b/gi, ' ')
      .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return { key, round };
  }

  // Test sends often add to the subject: "[TEST] ", "FW: ", "R2 - ".
  const subjectKey = s => versionOf(String(s || '').replace(/^(?:\s*(?:\[[^\]]{1,24}\]|(?:re|fwd?|test|proof|preview)\s*[:\-–]))+/i, '')).key;

  const SKETCH = 64;
  // A sample of the word pairs in a text, enough to tell how much two emails share.
  function fingerprint(text) {
    const words = wordsIn(String(text || '').toLowerCase()).map(w => w.s).filter(isWordy);
    const seen = new Set();
    for (let i = 0; i < words.length; i++) {
      let h = 0x811c9dc5;
      const s = words[i] + ' ' + (words[i + 1] || '');
      for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 0x01000193);
      seen.add(h >>> 0);
    }
    return [...seen].sort((x, y) => x - y).slice(0, SKETCH);
  }
  // 0 (nothing in common) to 1 (the same text).
  function likeness(a, b) {
    if (!a || !b || !a.length || !b.length) return 0;
    const inA = new Set(a), inB = new Set(b);
    const both = [...new Set(a.concat(b))].sort((x, y) => x - y).slice(0, SKETCH);
    return both.filter(h => inA.has(h) && inB.has(h)).length / both.length;
  }

  // Names that say nothing about which email it is.
  const GENERIC = /^(?:|index|email|e mail|mail|message|untitled|html|newsletter|pasted (?:email|html).*|\d+)$/;

  // What identifies an inbox record. Pages of one zip go by their folder, not the zip's name.
  function identity(rec) {
    const p = rec.parsed, b = p.bundle;
    const file = versionOf(b && b.pages > 1 ? b.base || b.entry : rec.name);
    const subject = subjectKey(p.subject);
    return {
      name: GENERIC.test(file.key) ? '' : file.key, subject: GENERIC.test(subject) ? '' : subject,
      round: file.round != null ? file.round : versionOf(b && b.base).round != null ? versionOf(b.base).round : versionOf(p.subject).round,
      print: (rec.meta || {}).print || [], date: Date.parse(p.date) || 0, added: rec.added || 0, sent: p.kind !== 'html',
    };
  }

  // What says that two records are versions of the same email: 3 the file name, 2 the subject,
  // 1 nearly the same text, 0 nothing. Different emails of one campaign can share a title and
  // pages of small print, so with different file names those two count for much less.
  function kinship(a, b) {
    const x = identity(a), y = identity(b), like = likeness(x.print, y.print);
    const named = !!x.name && !!y.name;
    const unlike = like < 0.1 && x.print.length > 8 && y.print.length > 8; // an email that's all pictures has no text to go by
    if (named && x.name === y.name) return unlike ? 0 : 3;
    if (x.subject && x.subject === y.subject && (x.sent || y.sent || !named)) return unlike ? 0 : 2;
    return like >= (named ? 0.9 : 0.75) ? 1 : 0;
  }

  // Sorts older versions first: by round (R1, v2), then the date sent, then when it was added.
  function order(a, b) {
    const x = identity(a), y = identity(b);
    if (x.round != null && y.round != null && x.round !== y.round) return x.round - y.round;
    if (x.date && y.date && x.date !== y.date) return x.date - y.date;
    return x.added - y.added;
  }

  // Other records that look like versions of this one, oldest first.
  const versions = (rec, all) => all.filter(r => r !== rec && r.id !== rec.id && kinship(rec, r) > 0).sort(order);

  // The one to compare it with: of the closest matches, the version just before it or,
  // for the oldest, the next one.
  function partner(rec, all) {
    const list = versions(rec, all), kin = list.map(r => kinship(rec, r)), best = Math.max(0, ...kin);
    const close = list.filter((r, i) => kin[i] === best), older = close.filter(r => order(r, rec) < 0);
    return older[older.length - 1] || close[0] || null;
  }

  return {
    match, wordsIn, textBlocks, diffText, followWords, diffLooks, diffShown, diffLinks, diffPictures, pixelDiff, diffStyles, diffChecks, urlDiff, diff, read,
    summary, partText, lookText, shownText, breakText, emptyText, versionOf, subjectKey, fingerprint, likeness, kinship, order, versions, partner,
  };
});
