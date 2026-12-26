import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { usersAPI, authAPI, followsAPI } from '../services/api';
import { PRIVACY_CONTACT_EMAIL } from '../config/constants';
import { isValidOrcid } from '../utils/orcidValidator';

const EU_FONT = '"EB Garamond", Georgia, serif';
const EU_FREQ = [{ key: 'every', label: 'Every change' }, { key: 'daily', label: 'Daily' }, { key: 'weekly', label: 'Weekly' }];

// Phase 80a: the own-profile "Email updates" section. Lists what the person follows,
// lets them change each frequency, stop one, or stop all (inline confirm).
const EmailUpdatesSection = () => {
  const [follows, setFollows] = useState(null); // null = loading
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);

  const load = () => followsAPI.list()
    .then((r) => { setLoadFailed(false); setFollows(r.data.follows); })
    .catch(() => { setLoadFailed(true); setFollows([]); });
  useEffect(() => { load(); }, []);

  const change = async (f, frequency) => {
    if (busy || f.frequency === frequency) return;
    setBusy(true); setError('');
    try {
      await followsAPI.save(f.edgeId != null ? { edgeId: f.edgeId, frequency } : { communityId: f.communityId, frequency });
      await load();
    } catch (e) { setError((e.response && e.response.data && e.response.data.error) || 'Could not save.'); }
    finally { setBusy(false); }
  };
  const stopOne = async (f) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await followsAPI.remove(f.id); await load(); }
    catch (e) { setError((e.response && e.response.data && e.response.data.error) || 'Could not stop.'); }
    finally { setBusy(false); }
  };
  const stopAll = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try { await followsAPI.removeAll(); setConfirmAll(false); await load(); }
    catch (e) { setError((e.response && e.response.data && e.response.data.error) || 'Could not stop.'); }
    finally { setBusy(false); }
  };

  const nameFor = (f) => {
    if (f.edgeId == null) return <a href={`/c/${f.communitySlug}`} style={euStyles.link}>{f.communityName}</a>;
    if (!f.available) return <span style={euStyles.muted}>A question that is no longer available</span>;
    return <a href={`/concept/${f.conceptId}?path=${(f.path || []).join(',')}`} style={euStyles.link}>{f.questionText}</a>;
  };

  return (
    <div style={euStyles.section}>
      <h3 style={euStyles.heading}>Email updates</h3>
      {error && <p style={euStyles.error}>{error}</p>}
      {follows === null ? (
        <p style={euStyles.muted}>Loading…</p>
      ) : loadFailed ? (
        <p style={euStyles.muted}>Could not load your email updates.</p>
      ) : follows.length === 0 ? (
        <p style={euStyles.muted}>You are not following anything. Use the Email updates button on a curated community or question.</p>
      ) : (
        <>
          <div style={euStyles.stopAllRow}>
            {confirmAll ? (
              <>
                <span style={euStyles.muted}>Stop all email updates?</span>
                <button style={euStyles.smallBtn} onClick={stopAll} disabled={busy}>Yes, stop all</button>
                <button style={euStyles.smallBtn} onClick={() => setConfirmAll(false)} disabled={busy}>Cancel</button>
              </>
            ) : (
              <button style={euStyles.smallBtn} onClick={() => setConfirmAll(true)} disabled={busy}>Stop all email updates</button>
            )}
          </div>
          {follows.map((f) => (
            <div key={f.id} style={euStyles.row}>
              <div style={euStyles.rowName}>{nameFor(f)}</div>
              <div style={euStyles.rowControls}>
                {f.available && EU_FREQ.map((opt) => (
                  <button
                    key={opt.key}
                    style={{ ...euStyles.freqBtn, ...(f.frequency === opt.key ? euStyles.freqBtnCurrent : {}) }}
                    onClick={() => change(f, opt.key)}
                    disabled={busy}
                  >{opt.label}</button>
                ))}
                <button style={euStyles.smallBtn} onClick={() => stopOne(f)} disabled={busy}>Stop</button>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
};

const euStyles = {
  section: { marginTop: '28px', paddingTop: '20px', borderTop: '1px solid #e0dcd2' },
  heading: { fontSize: '18px', fontFamily: EU_FONT, color: '#222', marginBottom: '12px' },
  row: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px 0', borderBottom: '1px solid #efece4' },
  rowName: { fontSize: '15px', fontFamily: EU_FONT, color: '#222' },
  rowControls: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' },
  freqBtn: { padding: '4px 10px', backgroundColor: 'transparent', color: '#333', border: '1px solid #ccc', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', fontFamily: EU_FONT },
  freqBtnCurrent: { border: '1px solid #333', backgroundColor: '#f3f1ea' },
  smallBtn: { padding: '4px 10px', backgroundColor: 'transparent', color: '#333', border: '1px solid #999', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', fontFamily: EU_FONT },
  stopAllRow: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '10px' },
  link: { color: '#1a1a1a', textDecoration: 'underline' },
  muted: { fontSize: '14px', color: '#777', fontFamily: EU_FONT },
  error: { fontSize: '13px', color: '#c33', fontFamily: EU_FONT },
};

const ProfilePage = () => {
  const { userId } = useParams();
  const { user, loading: authLoading, refreshUser } = useAuth();
  const navigate = useNavigate();

  const [profile, setProfile] = useState(null);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [error, setError] = useState(null);

  // ORCID state (dev-connect only; disconnect removed Phase 62c)
  const [orcidBusy, setOrcidBusy] = useState(false);
  const [orcidError, setOrcidError] = useState(null);
  const [orcidSuccess, setOrcidSuccess] = useState(null);

  // Dev-mode ORCID input
  const [devOrcidInput, setDevOrcidInput] = useState('');

  // Privacy & Data state (Phase 52c)
  const [editingEmail, setEditingEmail] = useState(false);
  const [emailDraft, setEmailDraft] = useState('');
  const [emailError, setEmailError] = useState(null);
  const [emailSuccess, setEmailSuccess] = useState(null);
  const [emailBusy, setEmailBusy] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState(null);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [exportStatus, setExportStatus] = useState(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState(null);

  const isOwnProfile = user && String(user.id) === String(userId);
  const isDev = import.meta.env.MODE !== 'production';

  useEffect(() => {
    const loadProfile = async () => {
      try {
        setLoadingProfile(true);
        setError(null);
        const res = await usersAPI.getUserProfile(userId);
        setProfile(res.data);
      } catch (err) {
        if (err.response?.status === 404) {
          setError('User not found');
        } else {
          setError('Failed to load profile');
        }
      } finally {
        setLoadingProfile(false);
      }
    };
    loadProfile();
  }, [userId]);

  // Load export status for own profile
  useEffect(() => {
    if (!isOwnProfile) return;
    usersAPI.getExportStatus()
      .then(res => setExportStatus(res.data))
      .catch(() => setExportStatus({ exports_used: 0, limit: 2 }));
  }, [isOwnProfile]);

  const handleEmailSave = async () => {
    const trimmed = emailDraft.trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!trimmed || !emailRegex.test(trimmed)) {
      setEmailError('Invalid email address.');
      return;
    }
    try {
      setEmailBusy(true);
      setEmailError(null);
      const res = await usersAPI.updateProfile({ email: trimmed });
      const nowVerified = res.data && res.data.emailVerified;
      setProfile(prev => ({ ...prev, email: trimmed, emailVerified: nowVerified }));
      await refreshUser();
      setEditingEmail(false);
      setEmailSuccess('Email updated');
      setTimeout(() => setEmailSuccess(null), 2000);
      // A changed address is unverified again; tell them a link is on its way.
      if (nowVerified === false) {
        setVerifyMsg(`We sent a link to ${trimmed}. It works for 24 hours.`);
      } else {
        setVerifyMsg(null);
      }
    } catch (err) {
      setEmailError(err.response?.data?.error || 'Failed to update email');
    } finally {
      setEmailBusy(false);
    }
  };

  const handleSendVerification = async () => {
    try {
      setVerifyBusy(true);
      setEmailError(null);
      await usersAPI.sendVerification();
      setVerifyMsg(`We sent a link to ${profile.email}. It works for 24 hours.`);
    } catch (err) {
      const code = err.response?.data?.error;
      if (code === 'already_verified') {
        setProfile(prev => ({ ...prev, emailVerified: true }));
        setVerifyMsg(null);
      } else {
        setEmailError('Could not send the verification email. Please try again.');
      }
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleExportDownload = async () => {
    try {
      setExportBusy(true);
      setExportError(null);
      const response = await usersAPI.exportMyData();
      const blob = new Blob([response.data], { type: 'application/json' });
      const url = window.URL.createObjectURL(blob);
      const a = window.document.createElement('a');
      a.href = url;
      const disposition = response.headers['content-disposition'] || '';
      const match = disposition.match(/filename="?([^"]+)"?/);
      a.download = match ? match[1] : `orca-export-${new Date().toISOString().slice(0, 10)}.json`;
      window.document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      // Refresh counter
      const statusRes = await usersAPI.getExportStatus();
      setExportStatus(statusRes.data);
    } catch (err) {
      if (err.response?.status === 429) {
        setExportError(`You have reached the limit of 2 exports per 12 months. Please contact ${PRIVACY_CONTACT_EMAIL} if you need additional access.`);
      } else {
        setExportError(err.response?.data?.error || 'Export failed');
      }
    } finally {
      setExportBusy(false);
    }
  };

  const handleDevConnect = async () => {
    if (!devOrcidInput.trim()) return;
    try {
      setOrcidBusy(true);
      setOrcidError(null);
      const res = await authAPI.devConnectOrcid(devOrcidInput.trim());
      setProfile(prev => ({ ...prev, orcidId: res.data.orcidId }));
      await refreshUser();
      setDevOrcidInput('');
      setOrcidSuccess('ORCID set successfully');
      setTimeout(() => setOrcidSuccess(null), 2000);
    } catch (err) {
      setOrcidError(err.response?.data?.error || 'Failed to set ORCID');
    } finally {
      setOrcidBusy(false);
    }
  };

  const formatDate = (dateStr) => {
    const d = new Date(dateStr);
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  };

  if (loadingProfile || authLoading) {
    return (
      <div style={styles.container}>
        <div style={styles.card}>
          <p style={styles.mutedText}>Loading...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div style={styles.container}>
        <div style={styles.card}>
          <p style={styles.errorText}>{error}</p>
          <button onClick={() => navigate('/')} style={styles.backLink}>← Back to Orca</button>
        </div>
      </div>
    );
  }

  return (
    <div style={styles.container}>
      <div style={styles.card}>
        <button onClick={() => navigate(-1)} style={styles.backLink}>← Back</button>

        <h1 style={styles.username}>{profile.username}</h1>

        {isValidOrcid(profile.orcidId) && (
          <div style={styles.orcidRow}>
            <span style={styles.orcidBadge}>iD</span>
            <a
              href={`https://orcid.org/${profile.orcidId}`}
              target="_blank"
              rel="noopener noreferrer"
              style={styles.orcidLink}
            >
              {profile.orcidId}
            </a>
          </div>
        )}

        <p style={styles.mutedText}>Member since {formatDate(profile.createdAt)}</p>

        {isOwnProfile && isDev && (
          <div style={styles.orcidSection}>
            {orcidError && <p style={styles.errorText}>{orcidError}</p>}
            {orcidSuccess && <p style={styles.successText}>{orcidSuccess}</p>}

            <div style={styles.devSection}>
              <p style={styles.devLabel}>Dev: Set ORCID manually</p>
              <div style={styles.devRow}>
                <input
                  type="text"
                  value={devOrcidInput}
                  onChange={e => setDevOrcidInput(e.target.value)}
                  placeholder="0000-0001-2345-6789"
                  style={styles.devInput}
                />
                <button onClick={handleDevConnect} disabled={orcidBusy} style={styles.devButton}>Set</button>
              </div>
            </div>
          </div>
        )}

        {isOwnProfile && <EmailUpdatesSection />}

        {isOwnProfile && (
          <div style={styles.privacySection}>
            <h3 style={styles.sectionHeading}>Privacy & Data</h3>

            {/* Email correction */}
            <div style={styles.subsection}>
              <p style={styles.subsectionLabel}>Email</p>
              {emailSuccess && <p style={styles.successText}>{emailSuccess}</p>}
              {emailError && <p style={styles.errorText}>{emailError}</p>}
              {!editingEmail ? (
                <>
                  <div style={styles.emailReadRow}>
                    <span style={styles.emailValue}>{profile.email || 'Not set'}</span>
                    {profile.emailVerified === false && <span style={styles.mutedText}>Not verified</span>}
                    <button
                      onClick={() => { setEmailDraft(profile.email || ''); setEditingEmail(true); setEmailError(null); }}
                      style={styles.editLink}
                    >
                      Edit
                    </button>
                  </div>
                  {profile.emailVerified === false && (
                    <div style={styles.verifyRow}>
                      {verifyMsg
                        ? <span style={styles.mutedText}>{verifyMsg}</span>
                        : <button onClick={handleSendVerification} disabled={verifyBusy} style={styles.cancelButton}>
                            {verifyBusy ? 'Sending…' : 'Send verification email'}
                          </button>}
                    </div>
                  )}
                </>
              ) : (
                <div style={styles.emailEditRow}>
                  <input
                    type="email"
                    value={emailDraft}
                    onChange={e => setEmailDraft(e.target.value)}
                    style={styles.emailInput}
                    placeholder="you@example.com"
                  />
                  <button onClick={handleEmailSave} disabled={emailBusy} style={styles.confirmButton}>
                    {emailBusy ? 'Saving...' : 'Save'}
                  </button>
                  <button onClick={() => { setEditingEmail(false); setEmailError(null); }} style={styles.cancelButton}>
                    Cancel
                  </button>
                </div>
              )}
            </div>

            {/* Data export */}
            <div style={styles.subsection}>
              <p style={styles.subsectionLabel}>Download my data</p>
              <p style={styles.mutedText}>
                Download a JSON file containing your account, contributions, votes, and subscriptions.
                You can download your data up to twice per 12-month period.
              </p>
              {exportError && <p style={styles.errorText}>{exportError}</p>}
              <button
                onClick={handleExportDownload}
                disabled={exportBusy || (exportStatus && exportStatus.exports_used >= exportStatus.limit)}
                style={{
                  ...styles.connectButton,
                  ...(exportStatus && exportStatus.exports_used >= exportStatus.limit ? styles.disabledButton : {}),
                }}
              >
                {exportBusy ? 'Preparing...' : exportStatus && exportStatus.exports_used >= exportStatus.limit ? 'Limit reached' : 'Download my data (JSON)'}
              </button>
              <p style={styles.counterText}>
                {exportStatus ? `${exportStatus.exports_used} of 2 exports used in the last 12 months.` : 'Loading...'}
              </p>
            </div>

            {/* Privacy contact */}
            <div style={styles.subsection}>
              <p style={styles.mutedText}>
                For other privacy requests — including data correction beyond email, account deletion
                assistance, or general privacy questions — contact us at{' '}
                <a href={`mailto:${PRIVACY_CONTACT_EMAIL}`} style={styles.privacyLink}>{PRIVACY_CONTACT_EMAIL}</a>.
              </p>
            </div>
          </div>
        )}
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
    backgroundColor: 'white',
    border: '1px solid #e0e0e0',
    borderRadius: '8px',
    padding: '32px 40px',
    maxWidth: '520px',
    width: '100%',
  },
  backLink: {
    background: 'none',
    border: 'none',
    color: '#666',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
    padding: 0,
    marginBottom: '20px',
    display: 'block',
  },
  username: {
    margin: '0 0 12px 0',
    fontSize: '28px',
    fontFamily: '"EB Garamond", Georgia, serif',
    fontWeight: '600',
    color: '#333',
  },
  orcidRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    marginBottom: '12px',
  },
  orcidBadge: {
    display: 'inline-block',
    backgroundColor: '#a6ce39',
    color: 'white',
    fontSize: '10px',
    fontWeight: '700',
    fontFamily: 'sans-serif',
    padding: '1px 4px',
    borderRadius: '3px',
    lineHeight: '1.2',
  },
  orcidLink: {
    color: '#333',
    fontSize: '15px',
    fontFamily: '"EB Garamond", Georgia, serif',
    textDecoration: 'none',
  },
  mutedText: {
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#888',
    margin: '0 0 6px 0',
    lineHeight: '1.5',
  },
  errorText: {
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#c44',
    margin: '0 0 8px 0',
  },
  successText: {
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#5a7a5a',
    margin: '0 0 8px 0',
  },
  orcidSection: {
    marginTop: '20px',
    paddingTop: '16px',
    borderTop: '1px solid #e0e0e0',
  },
  connectButton: {
    padding: '8px 20px',
    border: '1px solid #333',
    borderRadius: '4px',
    backgroundColor: '#333',
    color: 'white',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  confirmRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flexWrap: 'wrap',
  },
  confirmButton: {
    padding: '4px 12px',
    border: '1px solid #333',
    borderRadius: '4px',
    backgroundColor: '#333',
    color: 'white',
    cursor: 'pointer',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  cancelButton: {
    padding: '4px 12px',
    border: '1px solid #ccc',
    borderRadius: '4px',
    backgroundColor: 'transparent',
    color: '#333',
    cursor: 'pointer',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  devSection: {
    marginTop: '16px',
    paddingTop: '12px',
    borderTop: '1px dashed #ddd',
  },
  devLabel: {
    fontSize: '12px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#999',
    margin: '0 0 8px 0',
  },
  devRow: {
    display: 'flex',
    gap: '8px',
  },
  devInput: {
    flex: 1,
    padding: '6px 10px',
    border: '1px solid #ccc',
    borderRadius: '4px',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  devButton: {
    padding: '6px 14px',
    border: '1px solid #ccc',
    borderRadius: '4px',
    backgroundColor: 'transparent',
    color: '#333',
    cursor: 'pointer',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  privacySection: {
    marginTop: '20px',
    paddingTop: '16px',
    borderTop: '1px solid #e0e0e0',
  },
  sectionHeading: {
    margin: '0 0 16px 0',
    fontSize: '20px',
    fontFamily: '"EB Garamond", Georgia, serif',
    fontWeight: '600',
    color: '#333',
  },
  subsection: {
    marginBottom: '20px',
  },
  subsectionLabel: {
    margin: '0 0 6px 0',
    fontSize: '15px',
    fontFamily: '"EB Garamond", Georgia, serif',
    fontWeight: '600',
    color: '#333',
  },
  emailReadRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
  },
  verifyRow: {
    marginTop: '6px',
  },
  emailValue: {
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#333',
  },
  editLink: {
    background: 'none',
    border: 'none',
    color: '#888',
    cursor: 'pointer',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
    padding: 0,
    textDecoration: 'underline',
  },
  emailEditRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
  },
  emailInput: {
    flex: 1,
    minWidth: '180px',
    padding: '6px 10px',
    border: '1px solid #ccc',
    borderRadius: '4px',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  counterText: {
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#888',
    margin: '8px 0 0 0',
  },
  disabledButton: {
    opacity: 0.5,
    cursor: 'not-allowed',
  },
  privacyLink: {
    color: 'inherit',
    textDecoration: 'underline',
  },
};

export default ProfilePage;
