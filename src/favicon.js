'use strict';

const { normalizeHttpUrl, sniffImageMime } = require('./security');

const USER_AGENT = 'Mozilla/5.0 (compatible; AppsPortal/1.0; +favicon-fetcher)';

async function readLimited(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'));
  if (declared && declared > maxBytes) return null;
  const reader = response.body && response.body.getReader();
  if (!reader) return null;
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function parseAttributes(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(tag)) !== null) {
    attrs[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').replace(/&amp;/g, '&');
  }
  return attrs;
}

/** Extracts candidate icon URLs from an HTML document, best candidates first. */
function extractIconLinks(html, baseUrl) {
  const candidates = [];
  const tags = html.match(/<link\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const attrs = parseAttributes(tag);
    const rel = (attrs.rel || '').toLowerCase().split(/\s+/);
    if (!attrs.href || !(rel.includes('icon') || rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed'))) {
      continue;
    }
    let href;
    try {
      href = new URL(attrs.href, baseUrl).toString();
    } catch {
      continue;
    }
    let size = 16;
    const sizes = (attrs.sizes || '').toLowerCase();
    if (sizes === 'any') size = 512;
    else {
      const sm = sizes.match(/(\d+)x(\d+)/);
      if (sm) size = parseInt(sm[1], 10);
      else if (rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed')) size = 180;
    }
    if (/\.svg(\?|$)/i.test(href) || (attrs.type || '').includes('svg')) size = Math.max(size, 256);
    candidates.push({ href, size });
  }
  candidates.sort((a, b) => b.size - a.size);
  return [...new Set(candidates.map((c) => c.href))];
}

function decodeDataUri(uri) {
  const m = uri.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
  if (!m) return null;
  return m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
}

async function fetchWithTimeout(url, timeoutMs, accept) {
  return fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': USER_AGENT, Accept: accept },
  });
}

/**
 * Attempts to download the favicon for a page. Returns { data, mime } or null.
 * Only http(s) URLs are fetched, responses are size limited and validated as images.
 */
async function fetchFavicon(pageUrl, { timeoutMs = 5000, maxBytes = 512 * 1024, fetchImpl } = {}) {
  const doFetch = fetchImpl || fetchWithTimeout;
  const normalized = normalizeHttpUrl(pageUrl);
  if (!normalized) return null;

  let candidates = [];
  let base = normalized;
  try {
    const res = await doFetch(normalized, timeoutMs, 'text/html,application/xhtml+xml');
    if (res.ok && /html/i.test(res.headers.get('content-type') || '')) {
      base = normalizeHttpUrl(res.url) || normalized;
      const body = await readLimited(res, maxBytes);
      if (body) candidates = extractIconLinks(body.toString('utf8'), base);
    } else if (res.body) {
      await res.body.cancel().catch(() => {});
    }
  } catch {
    // Page not reachable; fall back to /favicon.ico below.
  }
  candidates.push(new URL('/favicon.ico', base).toString());
  if (base !== normalized) candidates.push(new URL('/favicon.ico', normalized).toString());

  for (const candidate of [...new Set(candidates)].slice(0, 6)) {
    try {
      let data;
      if (candidate.startsWith('data:')) {
        data = decodeDataUri(candidate);
      } else {
        if (!normalizeHttpUrl(candidate)) continue;
        const res = await doFetch(candidate, timeoutMs, 'image/*');
        if (!res.ok) {
          if (res.body) await res.body.cancel().catch(() => {});
          continue;
        }
        data = await readLimited(res, maxBytes);
      }
      if (!data || data.length > maxBytes) continue;
      const mime = sniffImageMime(data);
      if (mime) return { data, mime };
    } catch {
      // try next candidate
    }
  }
  return null;
}

module.exports = { fetchFavicon, extractIconLinks };
