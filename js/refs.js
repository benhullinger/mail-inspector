/*
 * Mail Inspector — what HTML and CSS point to: links, files, template tags,
 * and the code only Outlook reads. Shared by the zip reader, the checks and
 * the comparison. Works on strings, so it needs no browser.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./mime.js'));
  else root.Refs = factory(root.Mime);
})(typeof self !== 'undefined' ? self : this, function (Mime) {
  'use strict';

  /* ── Template tags ──────────────────────────────────────────────────── */

  // Each comment names a platform that writes tags this way.
  const TAG_STYLES = [
    /%%\[[\s\S]{1,2000}?\]%%/,                                // %%[ set @a = 1 ]%%  Marketing Cloud
    /\{\{[^{}\n]{0,40}\$\{[^{}\n]{1,80}\}[^{}\n]{0,80}\}\}/,  // {{${first_name}}}   Braze
    /\{\{\{?[^{}\n]{1,120}\}?\}\}/,                           // {{first_name}}      Handlebars, Liquid, Marketo
    /\{%[^%\n]{1,160}%\}/,                                    // {% if vip %}        Klaviyo
    /\*\|[^|\n]{1,80}\|\*/,                                   // *|FNAME|*           Mailchimp
    /%%[^%\n\s][^%\n]{0,120}%%/,                              // %%First Name%%      Marketing Cloud, Pardot
    /<%[^%\n]{1,160}%>/,                                      // <%= name %>         Adobe Campaign
    /\$\{[^{}\n]{1,80}\}/,                                    // ${name}
    /\{!\$?[A-Za-z][^{}\n]{0,80}\}/,                          // {!Contact.Name}     Salesforce
    /\{\$[A-Za-z][^{}\n]{0,60}\}/,                            // {$name}             MailerLite
    /\[\[[^[\]\n]{1,60}\]\]/,                                 // [[firstname]]       GetResponse
    /~~eloqua[^~\n]{1,200}~~/,                                // Eloqua, in links
    /\$[A-Z][A-Z0-9_]{1,40}\$/,                               // $FIRST_NAME$        Responsys
    /%[A-Z][A-Z0-9_-]{2,40}%/,                                // %FIRSTNAME%         ActiveCampaign
  ];
  const TAG_RE = new RegExp(TAG_STYLES.map(r => r.source).join('|'), 'g');
  // Placeholders people type into copy: [First Name], [unsubscribe].
  const PLACEHOLDER_RE = /\[(?:(?:first|last|full|company|customer|patient|recipient|contact|user|account)[ _-]?name|fname|lname|email[ _-]?address|unsubscribe(?:[ _-]?(?:link|url))?|webversion|preheader(?:[ _-]?text)?)\]/gi;
  const TAG_OPEN = /\{\{|\{%|\{!|\{\$|\$\{|\*\||%%|<%|\[\[|~~eloqua/;

  // Every different template tag in a string, in order.
  function tagsIn(str) {
    const s = String(str || '');
    const tags = [...s.matchAll(TAG_RE)];
    const inside = m => tags.some(t => m.index > t.index && m.index < t.index + t[0].length); // [[lname]] is one tag
    const typed = [...s.matchAll(PLACEHOLDER_RE)].filter(m => !inside(m));
    return [...new Set(tags.concat(typed).sort((a, b) => a.index - b.index).map(m => m[0]))];
  }

  // Contains a template tag, so where it leads can't be judged here.
  const isTemplated = ref => TAG_OPEN.test(String(ref || '')) || tagsIn(ref).length > 0;
  // Template tags swapped for a plain letter, so the rest of an address can be checked.
  const untag = s => tagsIn(s).reduce((r, t) => r.split(t).join('x'), s);

  /* ── CSS ────────────────────────────────────────────────────────────── */

  // Strings and url(…) are matched first, so "/*" inside them isn't taken for a comment.
  const CSS_COMMENT = /"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'|url\(\s*[^"')\s][^)]*\)|\/\*[\s\S]*?(?:\*\/|$)/gi;
  const stripCssComments = css => String(css || '').replace(CSS_COMMENT, m => (m[0] === '/' ? ' ' : m));

  const URL_SRC = 'url\\(\\s*(?:"([^"]*)"|\'([^\']*)\'|((?:\\\\.|[^\'"()\\s\\\\])(?:\\\\.|[^\'"()\\\\])*?))\\s*\\)';
  const URL_RE = new RegExp(URL_SRC, 'gi');
  const IMPORT_RE = new RegExp('@import\\s*(?:' + URL_SRC + '|"([^"]*)"|\'([^\']*)\')([^;{}]*)(?:;|$)', 'gi');
  const cssRef = (...m) => (m.find(x => x != null) || '').replace(/\\([^0-9a-f\n])/gi, '$1').trim();

  // Local files a stylesheet uses: [{ ref, kind: 'css' | 'import' }].
  function cssRefs(css) {
    const out = [];
    const add = (ref, kind) => { if (isLocalRef(ref)) out.push({ ref, kind }); };
    stripCssComments(css)
      .replace(IMPORT_RE, (m, a, b, c, d, e) => { add(cssRef(a, b, c, d, e), 'import'); return ' '; })
      .replace(URL_RE, (m, a, b, c) => { add(cssRef(a, b, c), 'css'); return m; });
    return out;
  }

  // Replaces what a stylesheet points to. onUrl(ref) gives the new address and
  // onImport(ref, media) the CSS to put in place of an @import; null leaves it alone.
  function rewriteCss(css, onUrl, onImport) {
    let s = stripCssComments(css);
    if (onImport) {
      s = s.replace(IMPORT_RE, (m, a, b, c, d, e, media) => {
        const r = onImport(cssRef(a, b, c, d, e), (media || '').trim());
        return r == null ? m : r;
      });
    }
    return s.replace(URL_RE, (m, a, b, c) => {
      const u = onUrl(cssRef(a, b, c));
      return u ? `url("${u}")` : m;
    });
  }

  // "color: red; background: url(a;b.png)" → [['color', 'red', important], …]
  function declarations(body) {
    const out = [];
    const parts = String(body || '').match(/(?:[^;"'(]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()"']|"[^"]*"|'[^']*'|\([^()]*\))*\)|["'(])+/g) || [];
    for (const p of parts) {
      const i = p.indexOf(':');
      const prop = p.slice(0, i).trim().toLowerCase();
      if (i < 1 || !/^[-\w*]+$/.test(prop)) continue;
      const raw = p.slice(i + 1).replace(/\s+/g, ' ').trim();
      const value = raw.replace(/\s*!\s*important\s*$/i, '');
      if (value) out.push([prop, value, value !== raw]);
    }
    return out;
  }

  // Style rules in order: [{ media, selector, decls }]. @font-face and @keyframes come
  // back with the at-rule as the selector and their text in `body`.
  function cssRules(css, media, out) {
    const s = stripCssComments(css).replace(/<!--|-->/g, ' ');
    out = out || [];
    const n = s.length;
    let from = 0;
    for (let i = 0; i < n; i++) {
      const c = s[i];
      if (c === '"' || c === '\'') { i = endOfString(s, i); continue; }
      if (c === ';' || c === '}') { from = i + 1; continue; }
      if (c !== '{') continue;
      const head = s.slice(from, i).replace(/\s+/g, ' ').trim();
      let depth = 1, j = i + 1;
      for (; j < n && depth; j++) {
        if (s[j] === '"' || s[j] === '\'') j = endOfString(s, j);
        else if (s[j] === '{') depth++;
        else if (s[j] === '}') depth--;
      }
      const body = s.slice(i + 1, depth ? n : j - 1);
      const at = /^@([\w-]+)\s*(.*)$/.exec(head);
      if (at && /^(media|supports|layer|container|document|-moz-document)$/i.test(at[1])) {
        const cond = /^media$/i.test(at[1]) ? at[2] : '@' + at[1] + ' ' + at[2];
        cssRules(body, media ? media + ' and ' + cond : cond, out);
      } else if (at) out.push({ media: media || '', selector: head, decls: [], body: body.replace(/\s+/g, ' ').trim() });
      else if (head) out.push({ media: media || '', selector: head, decls: declarations(body) });
      i = j - 1;
      from = j;
    }
    return out;
  }
  function endOfString(s, i) {
    const q = s[i];
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') j++;
      else if (s[j] === q || s[j] === '\n') return j;
    }
    return s.length;
  }

  /* ── HTML ───────────────────────────────────────────────────────────── */

  // Nobody sees what's in an ordinary comment. <!--[if mso]>…<![endif]--> stays, because
  // Outlook reads it; so does what's between <!--[if !mso]><!--> and <!--<![endif]-->.
  const withoutComments = html => String(html || '').replace(/<!--(?!-?>)(?!\s*\[if\b)[\s\S]*?(?:-->|$)/gi, ' ');

  function attrsOf(s) {
    const out = {};
    const re = /([^\s=/"']+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let m;
    while ((m = re.exec(s))) {
      const k = m[1].toLowerCase();
      if (!(k in out)) out[k] = m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] != null ? m[4] : '';
    }
    return out;
  }

  // Start tags in a piece of HTML: [{ tag, at, end }], `end` being where the tag stops.
  function scanTags(html) {
    const out = [];
    const re = /<([a-z][\w:-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
    let m;
    while ((m = re.exec(html))) out.push({ tag: m[1].toLowerCase(), at: attrsOf(m[2]), end: re.lastIndex });
    return out;
  }

  const attrText = v => Mime.decodeEntities(String(v || '')).trim();

  // A path to a file next to the HTML, not a URL, anchor or template tag.
  const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
  function isLocalRef(ref) {
    const r = String(ref || '').trim();
    return !!r && !SCHEME.test(r) && !r.startsWith('//') && r[0] !== '#' && !isTemplated(r);
  }

  // Every local file the HTML uses: images, backgrounds, stylesheets, and url() or
  // @import in styles. Outlook's own code inside conditional comments counts too.
  function htmlRefs(source) {
    const html = withoutComments(source);
    const refs = [];
    const push = (v, kind) => { const ref = attrText(v); if (isLocalRef(ref)) refs.push({ ref, kind }); };
    for (const { tag, at } of scanTags(html)) {
      if (at.src) push(at.src, tag === 'img' ? 'image' : 'file');
      if (at.background) push(at.background, 'image');
      if (at.poster) push(at.poster, 'image');
      if (at.srcset) at.srcset.split(',').forEach(c => push(c.trim().split(/\s+/)[0], 'image'));
      if (tag === 'link' && at.href && /\bstylesheet\b/i.test(at.rel || '')) push(at.href, 'stylesheet');
    }
    refs.push(...cssRefs(html.replace(/&quot;|&#0*34;/gi, '"').replace(/&apos;|&#0*39;/gi, '\'')));
    return refs;
  }

  /* ── Outlook-only code ──────────────────────────────────────────────── */

  // Given a comment's text, the HTML that Outlook for Windows reads from it ('' if none).
  function outlookCode(comment) {
    const m = /^\s*\[if\b([^\]]*)\]>([\s\S]*)$/i.exec(comment);
    if (!m || !/\b(?:mso|vml)\b/i.test(m[1]) || /!\s*\(?\s*(?:mso|vml)\b/i.test(m[1])) return '';
    return m[2].replace(/<!\[endif\]\s*$/i, '').trim();
  }

  // Links and pictures in that code: VML buttons, backgrounds and plain tags.
  function outlookRefs(code) {
    const links = [], images = [];
    for (const { tag, at, end } of scanTags(code)) {
      if (at.href && !/^(link|base)$/.test(tag)) {
        const rest = code.slice(end);
        const close = rest.search(new RegExp('</' + tag + '\\s*>', 'i'));
        const inner = close < 0 ? '' : rest.slice(0, close);
        links.push({ href: attrText(at.href), text: attrText(inner.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(), tag });
      }
      if (at.src && /^(img|v:\w+)$/.test(tag)) images.push({ src: attrText(at.src), alt: 'alt' in at ? attrText(at.alt) : null, tag });
      if (at.background) images.push({ src: attrText(at.background), alt: null, tag });
    }
    return { links, images };
  }

  /* ── Links ──────────────────────────────────────────────────────────── */

  const FILE_EXT = /\.(?:html?|php|aspx?|jsp|cfm|pdf|jpe?g|png|gif|svg|webp|css|js|txt|docx?|xlsx?|pptx?|zip|ics|mp4|mov)(?:[?#]|$)/i;
  const DOMAIN = /^(?:www\.|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}(?=[/?#:]|$))/i;
  const PLACEHOLDER_HREF = /^(?:undefined|null|nan|none|n\/?a|tb[dc]|todo|x{3,}|link|url|href|(?:insert|add|your)\b.*|\[object object\])$/i;

  // One typo away from http, or up to two from https ("htps", "hhtps", "httpss").
  function nearHttp(s) {
    if (/^s?ftps?$/.test(s)) return false;
    const dist = (a, b) => {
      let row = [...Array(b.length + 1).keys()];
      for (let i = 1; i <= a.length; i++) {
        const next = [i];
        for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        row = next;
      }
      return row[b.length];
    };
    return s.length < 9 && (dist(s, 'http') <= 1 || dist(s, 'https') <= (s.length > 4 ? 2 : 1));
  }

  const PRIVATE_HOST = /^(?:localhost$|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[::1\])|\.(?:local|localhost|internal|intranet|corp|lan|test)$/i;

  /**
   * What a link's address is and, if it can't work, why.
   * kind: empty | script | template | anchor | mailto | tel | https | http | other | broken
   * problem: null or { code, why }, where `why` completes “x” …
   */
  function linkInfo(raw) {
    const href = String(raw == null ? '' : raw).trim();
    const low = href.toLowerCase();
    const out = { kind: 'other', host: '', utm: [], problem: null };
    const as = kind => { out.kind = kind; return out; };
    const bad = (code, why) => { out.kind = 'broken'; out.problem = { code, why }; return out; };
    const flat = untag(href);

    if (/^(?:#|https?:\/\/)?$/.test(low)) return as('empty');
    if (/^(?:javascript|vbscript):/.test(low)) return as('script');
    if (/^[“”‘’"'«»]/.test(href)) return bad('typo', 'starts with a quote mark');
    if (/^%20/.test(href)) return bad('typo', 'starts with a space (%20)');
    if (PLACEHOLDER_HREF.test(href)) return bad('placeholder', 'isn’t a web address');
    if (/^(?:[[{<$*|~]|%%|@@|##|__)/.test(href) || (flat !== href && href.startsWith(tagsIn(href)[0]))) return as('template');
    if (href[0] === '#') return as('anchor');

    if (low.startsWith('mailto:')) {
      if (isTemplated(href.slice(7).split('?')[0])) return as('mailto');
      let to = flat.slice(7).split('?')[0];
      try { to = decodeURIComponent(to); } catch (e) { /* keep */ }
      const ok = to.split(/[,;]/).every(x => /^\s*[^\s@]+@[^\s@]+\.[^\s@]+\s*$/.test(x));
      if (to.trim() ? !ok : !/[?&](?:to|cc|bcc|subject|body)=/i.test(flat)) {
        return bad('mailto', to.trim() ? 'isn’t a complete email address' : 'has no email address');
      }
      return as('mailto');
    }
    if (low.startsWith('sms:') || (low.startsWith('tel:') && (/\d/.test(flat) || flat !== href))) return as('tel');
    if (low.startsWith('tel:')) return bad('tel', 'has no phone number');

    if (/^https?:/.test(low)) {
      const rest = href.slice(href.indexOf(':') + 1);
      if (/^\/\/\s*https?(?::|\/\/)/i.test(rest)) return bad('typo', 'has https:// in it twice');
      if (!/^\/\/[^/\\\s]/.test(rest)) return bad('typo', 'has a mistake in its https:// part');
      const site = rest.slice(2).split(/[/?#]/)[0];
      let u;
      try { u = new URL(flat); } catch (e) { return bad('invalid', /\s/.test(site) ? 'has a space in the website name' : 'isn’t a valid web address'); }
      if (!isTemplated(site)) {
        out.host = u.hostname;
        if (PRIVATE_HOST.test(u.hostname)) return bad('local', 'only works on a private computer or network');
        if (/[^\w.-]|\.\.|^\./.test(u.hostname) && u.hostname[0] !== '[') return bad('invalid', 'has a mistake in the website name');
        if (!/[.[]/.test(u.hostname)) return bad('invalid', 'has no full website name');
      }
      out.utm = [...u.searchParams].filter(([k]) => /^utm_/i.test(k)).map(([k, v]) => [k.slice(4).toLowerCase(), v]);
      return as(low.startsWith('https:') ? 'https' : 'http');
    }

    if (/^file:|^[a-z]:[\\/]|^\\\\/i.test(href)) return bad('local', 'points to a file on someone’s computer');
    if (href.startsWith('//')) return bad('scheme', 'needs https: in front');
    if (/^https?\s*[;.,]?\s*\/\//i.test(href) || /^:|^h\s*t\s*t\s*p\s*s?\s*:/i.test(href)) return bad('typo', 'has a mistake in its https:// part');
    const sch = /^([a-z][a-z0-9+-]*):/i.exec(href);
    if (sch) {
      if (/^localhost$/i.test(sch[1])) return bad('local', 'only works on a private computer or network');
      if (nearHttp(sch[1].toLowerCase())) return bad('typo', 'has a mistake in its https:// part');
      return as('other'); // app links: webcal:, whatsapp:, myapp://
    }
    if (/^[^\s@/]+@[^\s@/]+\.[a-z]{2,}$/i.test(href)) return bad('mailto', 'is an email address, so it needs mailto: in front');
    if (/^\+?[\d\s().-]{7,}$/.test(href)) return bad('tel', 'is a phone number, so it needs tel: in front');
    if (/\s/.test(href) && !href.includes('/')) return bad('placeholder', 'isn’t a web address');
    if (DOMAIN.test(href) && !(FILE_EXT.test(href) && !href.includes('/'))) return bad('scheme', 'needs https:// in front');
    return bad('relative', 'is only part of an address');
  }

  return {
    tagsIn, isTemplated, TAG_STYLES, untag,
    stripCssComments, cssRefs, rewriteCss, declarations, cssRules,
    withoutComments, attrsOf, scanTags, isLocalRef, htmlRefs,
    outlookCode, outlookRefs, linkInfo,
  };
});
