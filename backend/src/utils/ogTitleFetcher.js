// ogTitleFetcher.js — Server-side Open Graph title extraction with SSRF protections.
//
// Security sweep (item 11): hardened against DNS-rebinding and redirect-based SSRF.
//   - Redirects are followed BY HAND (at most 5). Every hop's hostname is resolved
//     and every resolved address validated BEFORE connecting.
//   - The connection is PINNED to the exact validated IP (via the agent `lookup`
//     hook), so a second DNS lookup at connect time cannot swap in an internal IP
//     (time-of-check/time-of-use rebinding).
//   - TLS still validates the certificate against the real hostname (servername is
//     the hostname; rejectUnauthorized stays on), so pinning the IP is safe.
//   - Blocked ranges include private/loopback/link-local, IPv4-mapped IPv6,
//     100.64.0.0/10 (CGNAT), multicast and reserved ranges.
//   - 5s per-hop timeout and an 8s overall wall-clock deadline (covering a slow page
//     that trickles bytes, not just a silent socket), 64 KB body cap, http(s) only.
//     Never throws — returns null.

const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const { URL } = require('url');

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 5000;        // per-hop socket inactivity timeout
const OVERALL_TIMEOUT_MS = 8000; // wall-clock cap for the whole fetch, redirects included
const MAX_BYTES = 64 * 1024;

// --- Blocked IP range checks ---

function isBlockedIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0) return true;                               // 0.0.0.0/8 "this network"
  if (a === 10) return true;                              // 10.0.0.0/8 private
  if (a === 100 && b >= 64 && b <= 127) return true;      // 100.64.0.0/10 CGNAT
  if (a === 127) return true;                             // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true;                // 169.254.0.0/16 link-local (incl. cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true;       // 172.16.0.0/12 private
  if (a === 192 && b === 0 && c === 0) return true;        // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return true;        // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true;                 // 192.168.0.0/16 private
  if (a === 198 && (b === 18 || b === 19)) return true;    // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true;     // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true;      // 203.0.113.0/24 TEST-NET-3
  if (a >= 224 && a <= 239) return true;                   // 224.0.0.0/4 multicast
  if (a >= 240) return true;                               // 240.0.0.0/4 reserved + 255.255.255.255 broadcast
  return false;
}

function isBlockedIPv6(ip) {
  let n = ip.toLowerCase();
  const pct = n.indexOf('%');
  if (pct !== -1) n = n.slice(0, pct);                     // drop zone id
  if (n === '::' || n === '::1') return true;              // unspecified / loopback
  // IPv4-mapped (::ffff:a.b.c.d) or -compatible: validate the embedded IPv4.
  if (n.includes('.')) {
    const quad = n.slice(n.lastIndexOf(':') + 1);
    if (net.isIPv4(quad)) return isBlockedIPv4(quad);
    return true; // dotted but not a clean quad = reject
  }
  if (n.startsWith('fc') || n.startsWith('fd')) return true;   // fc00::/7 unique-local
  if (n.startsWith('fe8') || n.startsWith('fe9') ||
      n.startsWith('fea') || n.startsWith('feb')) return true; // fe80::/10 link-local
  if (n.startsWith('ff')) return true;                         // ff00::/8 multicast
  return false;
}

function isBlockedIP(ip) {
  if (net.isIPv4(ip)) return isBlockedIPv4(ip);
  if (net.isIPv6(ip)) return isBlockedIPv6(ip);
  return true; // unknown format = reject
}

// Resolve every address for a hostname and return ONE validated IP to pin the
// connection to. Returns null if resolution fails or ANY resolved address is
// blocked (so a rebinding record that returns both a public and an internal IP is
// refused outright).
//
// `allow` is an optional Set of IP strings the caller explicitly permits even if
// they are in a blocked range. It is ONLY ever passed by the test harness (via the
// fetchOgTitle options argument) so a local server can be reached; it is never read
// from the environment or a default, so production never bypasses the block.
async function resolvePinnedAddress(hostname, allow) {
  const permitted = (ip) => !!(allow && allow.has(ip));
  if (net.isIP(hostname)) {
    return (isBlockedIP(hostname) && !permitted(hostname))
      ? null
      : { address: hostname, family: net.isIPv6(hostname) ? 6 : 4 };
  }
  let records;
  try {
    records = await dns.promises.lookup(hostname, { all: true });
  } catch {
    return null;
  }
  if (!records || records.length === 0) return null;
  for (const r of records) {
    if (isBlockedIP(r.address) && !permitted(r.address)) return null;
  }
  return { address: records[0].address, family: records[0].family };
}

// --- HTML title extraction via regex (no external parser needed) ---

function extractTitle(html) {
  const ogMatch = html.match(/<meta[^>]+property\s*=\s*["']og:title["'][^>]+content\s*=\s*["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content\s*=\s*["']([^"']+)["'][^>]+property\s*=\s*["']og:title["']/i);
  if (ogMatch) return ogMatch[1];

  const twMatch = html.match(/<meta[^>]+name\s*=\s*["']twitter:title["'][^>]+content\s*=\s*["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content\s*=\s*["']([^"']+)["'][^>]+name\s*=\s*["']twitter:title["']/i);
  if (twMatch) return twMatch[1];

  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleMatch) return titleMatch[1];

  return null;
}

// Perform ONE request to the validated+pinned target, bounded by `timeoutMs` of
// wall-clock (not just socket silence). Resolves to { redirect: location } for a
// 3xx, { html } for a 200 HTML body, or null.
function requestOnce(targetUrl, pinned, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let hardTimer = null;
    const done = (v) => {
      if (settled) return;
      settled = true;
      if (hardTimer) clearTimeout(hardTimer);
      resolve(v);
    };

    let parsed;
    try { parsed = new URL(targetUrl); } catch { return done(null); }
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;

    const options = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: (parsed.pathname || '/') + (parsed.search || ''),
      method: 'GET',
      headers: {
        'User-Agent': 'OrcaBot/1.0 (+https://orcaconcepts.org)',
        'Accept': 'text/html, */*;q=0.1',
        Host: parsed.host,
      },
      // Pin: Node connects to the already-validated IP; the hostname is still used
      // for the Host header and (https) TLS SNI + certificate validation. Node 20+
      // calls the lookup hook with { all: true } and expects an array of records; it
      // uses the (host, opts, cb) form otherwise. Answer both, or the connection
      // never resolves and every fetch returns null.
      lookup: (host, opts, cb) => {
        if (opts && opts.all) return cb(null, [{ address: pinned.address, family: pinned.family }]);
        return cb(null, pinned.address, pinned.family);
      },
      servername: isHttps ? parsed.hostname : undefined,
      // rejectUnauthorized defaults to true — certificates are checked.
    };

    let req;
    try {
      req = lib.request(options, (res) => {
        const status = res.statusCode;
        if ([301, 302, 303, 307, 308].includes(status)) {
          res.resume();
          return done({ redirect: res.headers.location || null });
        }
        if (status !== 200) { res.resume(); return done(null); }
        const ct = (res.headers['content-type'] || '').toLowerCase();
        if (!ct.includes('text/html') && !ct.startsWith('text/')) { res.resume(); return done(null); }

        const chunks = [];
        let total = 0;
        let capped = false;
        res.on('data', (c) => {
          if (capped) return;
          chunks.push(c);
          total += c.length;
          if (total >= MAX_BYTES) {
            capped = true;
            req.destroy();
            done({ html: Buffer.concat(chunks).toString('utf-8') });
          }
        });
        res.on('end', () => done({ html: Buffer.concat(chunks).toString('utf-8') }));
        res.on('error', () => done(null));
      });
    } catch {
      return done(null);
    }
    req.on('error', () => done(null));
    // Per-hop socket inactivity timeout...
    req.setTimeout(TIMEOUT_MS, () => { req.destroy(); done(null); });
    // ...plus an absolute wall-clock cap for this hop, so a page that trickles bytes
    // (resetting the inactivity timer forever) still cannot hold the request open.
    hardTimer = setTimeout(() => { try { req.destroy(); } catch (_) {} done(null); }, Math.max(1, timeoutMs));
    req.end();
  });
}

/**
 * Fetch the Open Graph (or fallback) title for a URL.
 * Returns a trimmed title string (max 255 chars) or null on any failure.
 * Never throws — all errors are caught and return null.
 *
 * @param {string} url
 * @param {{ allowAddress?: string|string[] }} [opts] — test-only: IP(s) to permit
 *   even in a blocked range so a local server can be reached. Never used in
 *   production (no env/default source).
 */
async function fetchOgTitle(url, opts = {}) {
  try {
    const allow = opts && opts.allowAddress
      ? new Set(Array.isArray(opts.allowAddress) ? opts.allowAddress : [opts.allowAddress])
      : null;
    const deadline = Date.now() + OVERALL_TIMEOUT_MS;
    let current = String(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (Date.now() >= deadline) return null; // overall wall-clock cap hit

      let parsed;
      try { parsed = new URL(current); } catch { return null; }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

      const pinned = await resolvePinnedAddress(parsed.hostname, allow);
      if (!pinned) return null;

      const budget = Math.max(1, Math.min(TIMEOUT_MS, deadline - Date.now()));
      const result = await requestOnce(current, pinned, budget);
      if (!result) return null;

      if (result.redirect) {
        if (hop === MAX_REDIRECTS) return null; // too many redirects
        let next;
        try { next = new URL(result.redirect, current).toString(); } catch { return null; }
        current = next;
        continue; // re-resolve + re-validate the new host before connecting
      }

      const rawTitle = extractTitle(result.html);
      if (!rawTitle) return null;
      const cleaned = rawTitle.replace(/[\r\n]+/g, ' ').trim();
      return cleaned.substring(0, 255) || null;
    }
    return null;
  } catch {
    return null;
  }
}

module.exports = { fetchOgTitle, isBlockedIP, resolvePinnedAddress };
