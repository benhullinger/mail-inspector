/*
 * Mail Inspector — the files that come with an email: its attachments, or the
 * other files in its zip. Finds the one a reference points to and gives it an
 * address the preview can load. Each open email has its own.
 */
(function (root) {
  'use strict';

  function mimeOf(att) {
    const m = (/^[a-z]+\/[\w.+-]+/.exec((att.mime || '').trim().toLowerCase()) || [''])[0];
    return !m || m === 'application/octet-stream' ? Mime.mimeFromName(att.name) : m;
  }
  // File types that can't hold scripts.
  const INERT = /^(?:image\/(?:p?jpe?g|a?png|gif|webp|avif|bmp|x-ms-bmp|tiff|x-icon|vnd\.microsoft\.icon|hei[cf])|(?:font|audio|video)\/.+|application\/pdf)$/;

  function toBase64(u8) {
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  function of(p) {
    const files = p.attachments, urls = new Map();

    // Which file a reference means, or -1. In a zip, paths are relative to the HTML,
    // or to the stylesheet's own folder (`dir`) when a stylesheet has them.
    let find;
    if (p.bundle) {
      const inZip = Zip.finder(files.map(f => f.path || f.name));
      find = (ref, dir) => { const hit = inZip(dir == null ? p.bundle.base : dir, ref); return hit ? hit.index : -1; };
    } else {
      find = ref => {
        if (!/^cid:/i.test(ref)) return files.findIndex(f => f.contentLocation && f.contentLocation === ref);
        let id = ref.slice(4);
        try { id = decodeURIComponent(id); } catch (e) { /* keep */ }
        id = id.replace(/^<|>$/g, '').toLowerCase();
        return files.findIndex(f => f.contentId && f.contentId.toLowerCase() === id);
      };
    }

    // The preview only gets images, fonts and media. An SVG can hold scripts, and as a
    // blob: address opened in its own tab it would run them with this app's access to
    // saved emails. A data: address has no such access.
    function url(i, forPreview) {
      const f = files[i];
      if (!f || !f.data) return null;
      const type = mimeOf(f);
      if (forPreview && !/^(image|font|video|audio)\//.test(type)) return null;
      if (!urls.has(i)) urls.set(i, INERT.test(type) ? URL.createObjectURL(new Blob([f.data], { type })) : `data:${type};base64,${toBase64(f.data)}`);
      return urls.get(i);
    }
    const resolve = (ref, dir) => url(find(ref, dir), true);

    // A stylesheet from the zip, with its own images, fonts and imports filled in.
    function stylesheet(ref, dir, parents) {
      const i = find(ref, dir), f = files[i];
      if (!f || !f.data || parents.includes(i)) return null;
      const here = Zip.dirOf(f.path);
      return Refs.rewriteCss(Mime.decodeText(f.data, 'utf-8'), u => resolve(u, here), (u, media) => {
        if (!Refs.isLocalRef(u)) return null;
        const css = stylesheet(u, here, parents.concat(i));
        return css == null ? '' : media ? `@media ${media}{${css}}` : css;
      });
    }

    return {
      find, url, resolve,
      stylesheet: p.bundle ? ref => stylesheet(ref, null, []) : null,
      free() { urls.forEach(u => { if (u.startsWith('blob:')) URL.revokeObjectURL(u); }); urls.clear(); },
    };
  }

  root.Assets = { of, mimeOf };
})(typeof self !== 'undefined' ? self : this);
