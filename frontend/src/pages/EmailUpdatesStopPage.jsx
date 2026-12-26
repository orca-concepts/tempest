import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

// Phase 80b: the logged-out "Stop these emails" page reached from an update email.
// Opening it changes NOTHING (mail scanners follow links by themselves); only clicking
// the button stops the emails. It names what would stop, then removes them on confirm.
const EmailUpdatesStopPage = () => {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const [state, setState] = useState({ loading: true, error: null, follows: null });
  const [done, setDone] = useState(false);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/follows/stop-info?token=${encodeURIComponent(token)}`);
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) setState({ loading: false, error: data.error || 'This link is not valid.', follows: null });
        else setState({ loading: false, error: null, follows: data.follows || [] });
      } catch (_) {
        if (!cancelled) setState({ loading: false, error: 'Could not reach the server.', follows: null });
      }
    })();
    return () => { cancelled = true; };
  }, [token]);

  const stop = async () => {
    setWorking(true);
    try {
      const res = await fetch(`/api/follows/stop?token=${encodeURIComponent(token)}`, { method: 'POST' });
      if (res.ok) setDone(true);
      else {
        const data = await res.json().catch(() => ({}));
        setState((s) => ({ ...s, error: data.error || 'This link is not valid.' }));
      }
    } catch (_) {
      setState((s) => ({ ...s, error: 'Could not reach the server.' }));
    } finally {
      setWorking(false);
    }
  };

  const describe = () => {
    const f = state.follows || [];
    if (f.length === 0) return 'these email updates';
    const parts = f.map((x) => (x.questionText ? `the question "${x.questionText}"` : x.communityName));
    if (parts.length === 1) return `updates about ${parts[0]}`;
    if (parts.length === 2) return `updates about ${parts[0]} and ${parts[1]}`;
    return `updates about ${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  };

  return (
    <div style={styles.container}>
      <div style={styles.card}>
        <div style={styles.title}>Email updates</div>
        {state.loading && <p style={styles.text}>Loading…</p>}
        {!state.loading && state.error && <p style={styles.text}>{state.error}</p>}
        {/* Valid link, but these follows are already gone (clicked before, or stopped
            elsewhere): say so, with no button. */}
        {!state.loading && !state.error && !done && state.follows && state.follows.length === 0 && (
          <p style={styles.text}>You have already stopped these emails.</p>
        )}
        {!state.loading && !state.error && !done && state.follows && state.follows.length > 0 && (
          <>
            <p style={styles.text}>This will stop {describe()}.</p>
            <p style={styles.subtext}>You can follow again any time from Orca.</p>
            <button onClick={stop} disabled={working} style={styles.button}>
              {working ? 'Stopping…' : 'Stop these emails'}
            </button>
          </>
        )}
        {done && <p style={styles.text}>You have been unsubscribed. You will not get these emails again.</p>}
      </div>
    </div>
  );
};

const styles = {
  container: {
    minHeight: '100vh',
    backgroundColor: '#faf9f7',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '20px',
  },
  card: {
    backgroundColor: '#faf9f6',
    border: '1px solid #d0d0d0',
    borderRadius: '6px',
    boxShadow: '0 4px 20px rgba(0, 0, 0, 0.15)',
    width: '100%',
    maxWidth: '420px',
    padding: '28px 32px 32px',
    fontFamily: '"EB Garamond", Georgia, serif',
    display: 'flex',
    flexDirection: 'column',
    gap: '14px',
    textAlign: 'center',
  },
  title: {
    fontSize: '20px',
    fontWeight: '600',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#333',
    borderBottom: '1px solid #d0d0d0',
    paddingBottom: '12px',
  },
  text: {
    fontSize: '15px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#555',
    margin: 0,
    lineHeight: '1.5',
  },
  subtext: {
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#888',
    margin: 0,
  },
  button: {
    padding: '10px',
    fontSize: '15px',
    fontWeight: '500',
    fontFamily: '"EB Garamond", Georgia, serif',
    backgroundColor: '#333',
    color: '#faf9f6',
    border: '1px solid #333',
    borderRadius: '4px',
    cursor: 'pointer',
  },
};

export default EmailUpdatesStopPage;
