// safeBrowsing.js — Google Safe Browsing v4 API wrapper.
// Fail-open semantics: on any error (network, timeout, missing key), returns safe.
// Never throws.

const API_KEY = process.env.GOOGLE_SAFE_BROWSING_API_KEY;

if (!API_KEY) {
  console.warn('[safeBrowsing] GOOGLE_SAFE_BROWSING_API_KEY not set — all URLs will be allowed');
}

/**
 * Check a URL against Google Safe Browsing v4.
 * @param {string} url — the URL to check
 * @returns {Promise<{ safe: boolean, threats: string[] }>}
 */
async function checkUrl(url) {
  if (!API_KEY) {
    return { safe: true, threats: [] };
  }

  const body = JSON.stringify({
    client: { clientId: 'orca-concepts', clientVersion: '1.0.0' },
    threatInfo: {
      threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
      platformTypes: ['ANY_PLATFORM'],
      threatEntryTypes: ['URL'],
      threatEntries: [{ url }],
    },
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(
      `https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: controller.signal,
      }
    );

    clearTimeout(timeout);

    if (!response.ok) {
      console.warn(`[safeBrowsing] API returned ${response.status}`);
      return { safe: true, threats: [] };
    }

    const data = await response.json();
    if (data.matches && data.matches.length > 0) {
      const threats = [...new Set(data.matches.map(m => m.threatType))];
      return { safe: false, threats };
    }

    return { safe: true, threats: [] };
  } catch (err) {
    clearTimeout(timeout);
    console.warn(`[safeBrowsing] check failed: ${err.message}`);
    return { safe: true, threats: [] };
  }
}

/**
 * Check many URLs in one API round-trip (chunked). Used by the importer, which
 * validates every new/changed answer URL at once. Fail-open like checkUrl: any
 * error (network, timeout, missing key) yields an empty unsafe set.
 * @param {string[]} urls
 * @returns {Promise<Map<string, string[]>>} map of unsafe url → threat types
 *          (only unsafe URLs appear; a safe URL is simply absent).
 */
async function checkUrls(urls) {
  const unsafe = new Map();
  const unique = [...new Set((urls || []).filter((u) => typeof u === 'string' && u))];
  if (unique.length === 0 || !API_KEY) {
    return unsafe;
  }

  // Safe Browsing accepts up to 500 threat entries per request.
  const CHUNK = 500;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK);
    const body = JSON.stringify({
      client: { clientId: 'orca-concepts', clientVersion: '1.0.0' },
      threatInfo: {
        threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
        platformTypes: ['ANY_PLATFORM'],
        threatEntryTypes: ['URL'],
        threatEntries: chunk.map((url) => ({ url })),
      },
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(
        `https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${API_KEY}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: controller.signal }
      );
      clearTimeout(timeout);
      if (!response.ok) {
        console.warn(`[safeBrowsing] batch API returned ${response.status}`);
        continue; // fail open for this chunk
      }
      const data = await response.json();
      for (const m of (data.matches || [])) {
        const u = m.threat && m.threat.url;
        if (!u) continue;
        const list = unsafe.get(u) || [];
        if (!list.includes(m.threatType)) list.push(m.threatType);
        unsafe.set(u, list);
      }
    } catch (err) {
      clearTimeout(timeout);
      console.warn(`[safeBrowsing] batch check failed: ${err.message}`);
      // fail open for this chunk
    }
  }
  return unsafe;
}

module.exports = { checkUrl, checkUrls };
