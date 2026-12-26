import { useState, useEffect } from 'react';

// Phone-layout breakpoint. True when the viewport is 700px wide or narrower.
// The value is read synchronously on first render (no flash of the desktop
// layout), updated when the media query changes, and the listener is cleaned up.
// Inline styles only — components branch on this value rather than using CSS
// media queries.
const QUERY = '(max-width: 700px)';

export default function useIsPhone() {
  const [isPhone, setIsPhone] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(QUERY).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mql = window.matchMedia(QUERY);
    const onChange = (e) => setIsPhone(e.matches);
    // Keep state in sync if the media query already changed before this ran.
    setIsPhone(mql.matches);
    if (mql.addEventListener) mql.addEventListener('change', onChange);
    else mql.addListener(onChange); // older Safari
    return () => {
      if (mql.removeEventListener) mql.removeEventListener('change', onChange);
      else mql.removeListener(onChange);
    };
  }, []);

  return isPhone;
}
