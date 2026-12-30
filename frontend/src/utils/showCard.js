// Phase 83 / 83c: scroll to and highlight a question's card, keep it in view while
// the page settles, and optionally bring one of its answer rows into view. This is
// the single shared helper used by both Concept.jsx and Root.jsx (it replaced the
// two copies of `highlightCard`).
//
// The card is looked up INSIDE the given tab container, never with a bare
// document.getElementById: every open tab (hidden ones included) is in the document
// at once, so a global lookup could match a `qcard-…` in a different, hidden tab.

const HIGHLIGHT = '#fffbcc';

// 83c point 3: at most one card is highlighted app-wide, and we always restore the
// colour the card had BEFORE any highlight (never store the yellow as its original).
let active = null;        // { el, originalBg }
let activeTimer = null;   // removes the highlight after ~2.5s
let settle = null;        // the running position keeper/settler ({ cancel })

function clearHighlight() {
  if (activeTimer) { clearTimeout(activeTimer); activeTimer = null; }
  if (active) {
    try { active.el.style.backgroundColor = active.originalBg; } catch (e) { /* detached node */ }
    active = null;
  }
}
function stopSettle() {
  if (settle) { try { settle.cancel(); } catch (e) { /* ignore */ } settle = null; }
}

// 83c point 1: the visible area is what lies between the header and the fixed
// search bar (at phone width too). The search bar is marked data-orca-searchbar;
// several exist (one per open tab), so take the visible one highest on screen.
function searchBarTop() {
  let top = window.innerHeight;
  document.querySelectorAll('[data-orca-searchbar]').forEach((b) => {
    const r = b.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.top > 0 && r.top < top) top = r.top;
  });
  return top;
}
function visibleBand() {
  const header = document.querySelector('header');
  const top = header ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
  let bottom = searchBarTop();
  if (!(bottom > top)) bottom = window.innerHeight;
  return { top, bottom };
}

// Scroll the window so the card sits in the band: centered, or top-at-top when it is
// taller than the band. With an answerId, make sure that answer's title/first lines
// are inside the band (a tall card can push it below the fold).
function positionCard(el, answerId, container, behavior) {
  const band = visibleBand();
  const bandH = band.bottom - band.top;
  const rect = el.getBoundingClientRect();
  const desiredTop = rect.height > bandH ? band.top : band.top + (bandH - rect.height) / 2;
  const delta = rect.top - desiredTop;
  if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior });
  if (answerId != null && container) {
    const ans = container.querySelector(`#answer-${answerId}`);
    if (ans) {
      const ar = ans.getBoundingClientRect();
      if (ar.top < band.top + 4 || ar.top > band.bottom - 40) {
        window.scrollBy({ top: ar.top - (band.top + 8), behavior });
      }
    }
  }
}

export default function showCard(container, { edgeId, answerId = null, smooth = true, isReady = null } = {}) {
  if (!container || edgeId == null) return false;
  const el = container.querySelector(`#qcard-${edgeId}`);
  if (!el) return false;

  // Restore the previous card and cancel any running keeper before touching this one,
  // so two cards are never yellow at once and the original colour is never the yellow.
  clearHighlight();
  stopSettle();
  const originalBg = el.style.backgroundColor;

  const prefersReduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const animate = smooth && !prefersReduced;

  // 83c point 5: focus for keyboard users, but with no focus ring (the highlight
  // already marks the card) and no second scroll.
  if (typeof el.focus === 'function') {
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    el.style.outline = 'none';
    try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
  }

  el.style.backgroundColor = HIGHLIGHT;
  active = { el, originalBg };
  activeTimer = setTimeout(clearHighlight, 2500);

  positionCard(el, answerId, container, animate ? 'smooth' : 'auto');

  // Keep the card in view as the layout settles, and stop at once on any reader
  // interaction (wheel, tap, click, key) — our own scrollBy does not fire these.
  let cancelled = false;
  let tid = null;
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  const onInteract = () => { cancelled = true; cleanup(); };
  function cleanup() {
    if (tid) { clearTimeout(tid); tid = null; }
    events.forEach((e) => window.removeEventListener(e, onInteract));
    if (settle === ctl) settle = null;
  }
  const ctl = { cancel: () => { cancelled = true; cleanup(); } };
  settle = ctl;
  events.forEach((e) => window.addEventListener(e, onInteract, { passive: true }));

  if (animate) {
    // Same page: correct once after the smooth scroll has ended.
    tid = setTimeout(() => { if (!cancelled) positionCard(el, answerId, container, 'auto'); cleanup(); }, 450);
  } else {
    // Arrived on a page whose tag chips load later and grow the cards above:
    // re-correct until the card's document position is still for ~0.5s. Phase 84a-1:
    // stillness does not count until isReady() is true (the community's tag groups have
    // loaded or failed), so a late tag load no longer pushes the card out of view. Caps:
    // 3s after isReady() first becomes true, and 10s in total.
    const start = Date.now();
    let lastDocTop = null, stableSince = null, readySince = null;
    const ready = () => { try { return isReady ? !!isReady() : true; } catch (e) { return true; } };
    const step = () => {
      if (cancelled) { cleanup(); return; }
      const now = Date.now();
      const isR = ready();
      if (isR && readySince == null) readySince = now;
      if ((now - start > 10000) || (readySince != null && now - readySince > 3000)) {
        positionCard(el, answerId, container, 'auto'); cleanup(); return;
      }
      const docTop = el.getBoundingClientRect().top + window.scrollY; // invariant under our own scroll
      positionCard(el, answerId, container, 'auto');
      if (isR && lastDocTop != null && Math.abs(docTop - lastDocTop) < 1) {
        if (stableSince == null) stableSince = now;
        if (now - stableSince >= 500) { cleanup(); return; }
      } else {
        stableSince = null;
      }
      lastDocTop = docTop;
      tid = setTimeout(step, 60);
    };
    tid = setTimeout(step, 60);
  }
  return true;
}
