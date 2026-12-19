import React, { useState, useEffect } from 'react';
import { communitiesAPI, feedbackAPI } from '../services/api';
import OrcidBadge from './OrcidBadge';
import TagSettingsOverlay from './TagSettingsOverlay';
import ImportOverlay from './ImportOverlay';
import CopyCommunityOverlay from './CopyCommunityOverlay';

// Phase 72a: community header controls — a Share button (copies the /c/:slug
// share URL) for everyone, and an owners panel (add/remove owners) for owners.
// Phase 72e-2: a curated community's owners also get an Inbox button (total open
// feedback count) that opens the owner inbox overlay.
const CommunityHeaderControls = ({
  communityId, communitySlug, isOwner, onCommunitiesChanged,
  communityMode = 'open', onOpenInbox, inboxRefreshKey = 0,
  onTagsChanged, onImported,
  // Phase 75c: copying. communityName is the source name (overlay prefill); isGuest
  // hides Copy; onCopied(newCommunity) switches to the new community.
  communityName = '', isGuest = false, onCopied,
}) => {
  const [shareCopied, setShareCopied] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  // Phase 75c: the source description, loaded when Copy is opened (same path as
  // openRename), so the overlay can prefill it.
  const [copySourceDescription, setCopySourceDescription] = useState('');

  const openCopy = () => {
    setCopySourceDescription('');
    setCopyOpen(true);
    if (!communitySlug) return;
    communitiesAPI.getCommunityBySlug(communitySlug)
      .then((res) => setCopySourceDescription(res.data.community.description || ''))
      .catch(() => { /* leave empty on failure */ });
  };
  const [inboxOpenCount, setInboxOpenCount] = useState(0);

  // Phase 72e-2: the Inbox badge (curated owners only). Re-reads when the inbox
  // closes (inboxRefreshKey bumps) so owner status changes update the count.
  useEffect(() => {
    let cancelled = false;
    if (!(communityMode === 'curated' && isOwner && communityId)) { setInboxOpenCount(0); return; }
    feedbackAPI.getInbox(communityId)
      .then((res) => { if (!cancelled) setInboxOpenCount(res.data?.counts?.open || 0); })
      .catch(() => { if (!cancelled) setInboxOpenCount(0); });
    return () => { cancelled = true; };
  }, [communityId, communityMode, isOwner, inboxRefreshKey]);
  const [ownersOpen, setOwnersOpen] = useState(false);
  const [owners, setOwners] = useState([]);
  const [ownersLoading, setOwnersLoading] = useState(false);
  const [newOwner, setNewOwner] = useState('');
  const [ownerError, setOwnerError] = useState('');
  const [busy, setBusy] = useState(false);

  // Rename (curated owners only)
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameName, setRenameName] = useState('');
  const [renameDescription, setRenameDescription] = useState('');
  const [renameError, setRenameError] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);

  const openRename = async () => {
    setRenameOpen(true);
    setRenameError('');
    // Prefill current name + description from the community record.
    setRenameName('');
    setRenameDescription('');
    if (!communitySlug) return;
    try {
      const res = await communitiesAPI.getCommunityBySlug(communitySlug);
      setRenameName(res.data.community.name || '');
      setRenameDescription(res.data.community.description || '');
    } catch { /* leave fields empty on failure */ }
  };

  const handleRename = async () => {
    const name = renameName.trim();
    if (renameBusy) return;
    if (!name) { setRenameError('Name is required'); return; }
    setRenameBusy(true);
    setRenameError('');
    try {
      await communitiesAPI.renameCommunity(communityId, name, renameDescription.trim());
      setRenameOpen(false);
      // Re-fetch the community list so the new name propagates everywhere
      // (page header, sidebar button, communities list, cached state) without a reload.
      if (onCommunitiesChanged) onCommunitiesChanged();
    } catch (err) {
      setRenameError(err.response?.data?.error || 'Could not rename community');
    } finally {
      setRenameBusy(false);
    }
  };

  const shareUrl = communitySlug
    ? `${window.location.origin}/c/${communitySlug}`
    : window.location.origin;

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = shareUrl;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setShareCopied(true);
    setTimeout(() => setShareCopied(false), 2000);
  };

  const loadOwners = async () => {
    if (!communitySlug) return;
    setOwnersLoading(true);
    try {
      const res = await communitiesAPI.getCommunityBySlug(communitySlug);
      setOwners(res.data.community.owners || []);
    } catch {
      setOwners([]);
    } finally {
      setOwnersLoading(false);
    }
  };

  const openOwners = () => {
    setOwnersOpen(true);
    setOwnerError('');
    setNewOwner('');
    loadOwners();
  };

  const handleAddOwner = async () => {
    const username = newOwner.trim();
    if (!username || busy) return;
    setBusy(true);
    setOwnerError('');
    try {
      await communitiesAPI.addOwner(communityId, username);
      setNewOwner('');
      await loadOwners();
      if (onCommunitiesChanged) onCommunitiesChanged();
    } catch (err) {
      setOwnerError(err.response?.data?.error || 'Could not add owner');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveOwner = async (userId) => {
    if (busy) return;
    setBusy(true);
    setOwnerError('');
    try {
      await communitiesAPI.removeOwner(communityId, userId);
      await loadOwners();
      if (onCommunitiesChanged) onCommunitiesChanged();
    } catch (err) {
      setOwnerError(err.response?.data?.error || 'Could not remove owner');
    } finally {
      setBusy(false);
    }
  };

  const isLastOwner = owners.length <= 1;

  return (
    <div style={styles.row}>
      <button style={styles.button} onClick={handleShare} title="Copy this community's share link">
        {shareCopied ? 'Copied!' : 'Share'}
      </button>
      {communityMode === 'curated' && isOwner && onOpenInbox && (
        <button style={styles.button} onClick={() => onOpenInbox(communityId)} title="Reader feedback inbox for this community">
          Inbox{inboxOpenCount > 0 ? ` (${inboxOpenCount})` : ''}
        </button>
      )}
      {communityMode === 'curated' && isOwner && (
        <button style={styles.button} onClick={openRename} title="Rename this community">
          Rename
        </button>
      )}
      {communityMode === 'curated' && isOwner && (
        <button style={styles.button} onClick={() => setTagsOpen(true)} title="Manage tag groups and values">
          Tags
        </button>
      )}
      {communityMode === 'curated' && isOwner && (
        <button style={styles.button} onClick={() => setImportOpen(true)} title="Import questions from an orca-import file">
          Import
        </button>
      )}
      {tagsOpen && (
        <TagSettingsOverlay
          communityId={communityId}
          onClose={() => setTagsOpen(false)}
          onChanged={onTagsChanged}
        />
      )}
      {importOpen && (
        <ImportOverlay
          communityId={communityId}
          onClose={() => setImportOpen(false)}
          onImported={onImported}
        />
      )}
      {isOwner && (
        <button style={styles.button} onClick={openOwners} title="Manage community owners">
          Owners
        </button>
      )}
      {!isGuest && (
        <button style={styles.button} onClick={openCopy} title="Copy this community into a new curated community you own">
          Copy
        </button>
      )}
      {copyOpen && (
        <CopyCommunityOverlay
          communityId={communityId}
          sourceName={communityName}
          sourceMode={communityMode}
          sourceDescription={copySourceDescription}
          onClose={() => setCopyOpen(false)}
          onCopied={(community) => { setCopyOpen(false); if (onCopied) onCopied(community); }}
        />
      )}

      {renameOpen && (
        <div style={styles.overlay} onClick={() => setRenameOpen(false)}>
          <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
            <div style={styles.modalTitle}>Rename community</div>
            <div style={styles.renameField}>
              <span style={styles.renameLabel}>Name</span>
              <input
                type="text"
                value={renameName}
                onChange={(e) => { setRenameName(e.target.value); setRenameError(''); }}
                onKeyDown={(e) => { if (e.key === 'Enter') handleRename(); }}
                maxLength={255}
                style={styles.input}
              />
            </div>
            <div style={styles.renameField}>
              <span style={styles.renameLabel}>Description</span>
              <textarea
                value={renameDescription}
                onChange={(e) => setRenameDescription(e.target.value)}
                rows={3}
                style={styles.textarea}
              />
            </div>
            {renameError && <div style={styles.error}>{renameError}</div>}
            <div style={styles.renameButtons}>
              <button
                style={{ ...styles.button, ...(renameBusy ? styles.disabled : {}) }}
                onClick={handleRename}
                disabled={renameBusy}
              >
                {renameBusy ? 'Saving…' : 'Save'}
              </button>
              <button style={styles.button} onClick={() => setRenameOpen(false)} disabled={renameBusy}>Cancel</button>
            </div>
            <div style={styles.renameNote}>The share link (/c/{communitySlug}) will not change.</div>
          </div>
        </div>
      )}

      {ownersOpen && (
        <div style={styles.overlay} onClick={() => setOwnersOpen(false)}>
          <div style={styles.modal} onClick={(e) => e.stopPropagation()}>
            <div style={styles.modalTitle}>Community owners</div>
            {ownersLoading ? (
              <div style={styles.muted}>Loading…</div>
            ) : (
              <div style={styles.ownerList}>
                {owners.map((o) => (
                  <div key={o.userId} style={styles.ownerItem}>
                    <span style={styles.ownerName}>
                      {o.username || '[deleted user]'}
                      {o.orcidId && <OrcidBadge orcidId={o.orcidId} />}
                    </span>
                    <button
                      style={{ ...styles.removeBtn, ...(isLastOwner ? styles.removeBtnDisabled : {}) }}
                      onClick={() => handleRemoveOwner(o.userId)}
                      disabled={isLastOwner || busy}
                      title={isLastOwner ? 'A community must keep at least one owner' : 'Remove this owner'}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div style={styles.addRow}>
              <input
                type="text"
                value={newOwner}
                onChange={(e) => setNewOwner(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleAddOwner(); }}
                placeholder="Add owner by username"
                style={styles.input}
              />
              <button
                style={{ ...styles.button, ...(busy ? styles.disabled : {}) }}
                onClick={handleAddOwner}
                disabled={busy}
              >
                Add
              </button>
            </div>
            {ownerError && <div style={styles.error}>{ownerError}</div>}
            <div style={styles.closeRow}>
              <button style={styles.button} onClick={() => setOwnersOpen(false)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const FONT = '"EB Garamond", Georgia, serif';
const styles = {
  row: { display: 'flex', alignItems: 'center', gap: '8px' },
  button: {
    padding: '6px 14px',
    backgroundColor: 'transparent',
    color: '#333',
    border: '1px solid #333',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: FONT,
    fontWeight: '500',
    whiteSpace: 'nowrap',
  },
  disabled: { opacity: 0.5, cursor: 'default' },
  overlay: {
    position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.3)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    zIndex: 10000,
  },
  modal: {
    backgroundColor: '#faf9f6',
    border: '1px solid #d4d0c8',
    borderRadius: '6px',
    padding: '24px',
    maxWidth: '420px',
    width: '90%',
    fontFamily: FONT,
  },
  modalTitle: { fontSize: '18px', color: '#222', marginBottom: '14px' },
  muted: { fontSize: '14px', color: '#888' },
  ownerList: { display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '14px' },
  ownerItem: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    padding: '6px 10px', border: '1px solid #e0dcd2', borderRadius: '4px', backgroundColor: '#fffdf9',
  },
  ownerName: { fontSize: '15px', color: '#333', display: 'flex', alignItems: 'center', gap: '6px' },
  removeBtn: {
    padding: '3px 10px', fontSize: '13px', fontFamily: FONT,
    backgroundColor: 'transparent', color: '#555', border: '1px solid #ccc',
    borderRadius: '4px', cursor: 'pointer',
  },
  removeBtnDisabled: { opacity: 0.4, cursor: 'default' },
  addRow: { display: 'flex', gap: '8px', marginBottom: '8px' },
  input: {
    flex: 1, padding: '8px 10px', fontSize: '14px', fontFamily: FONT,
    border: '1px solid #ccc', borderRadius: '4px', outline: 'none',
    color: '#333', backgroundColor: 'white',
  },
  error: { fontSize: '13px', color: '#c33', marginBottom: '8px' },
  closeRow: { display: 'flex', justifyContent: 'flex-end' },
  renameField: { display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '12px' },
  renameLabel: { fontSize: '13px', color: '#666', fontFamily: FONT },
  textarea: {
    padding: '8px 10px', fontSize: '14px', fontFamily: FONT,
    border: '1px solid #ccc', borderRadius: '4px', outline: 'none',
    color: '#333', backgroundColor: 'white', resize: 'vertical', boxSizing: 'border-box',
  },
  renameButtons: { display: 'flex', gap: '8px', marginBottom: '8px' },
  renameNote: { fontSize: '12px', color: '#999', fontFamily: FONT },
};

export default CommunityHeaderControls;
