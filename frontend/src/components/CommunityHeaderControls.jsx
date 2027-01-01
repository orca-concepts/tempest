import React, { useState, useEffect, useRef } from 'react';
import { communitiesAPI, feedbackAPI } from '../services/api';
import OrcidBadge from './OrcidBadge';
import TagSettingsOverlay from './TagSettingsOverlay';
import ImportOverlay from './ImportOverlay';
import CopyCommunityOverlay from './CopyCommunityOverlay';
import FollowButton from './FollowButton';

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
  // Phase 77: contributor role. isContributor = the requester is a (non-owner)
  // contributor; currentUserId is needed for the self-"Leave" control; onPeopleChanged
  // refreshes the community record after a leave so the role flags update.
  isContributor = false, currentUserId = null, onPeopleChanged,
  // Phase 80a: opens the login window when a guest clicks "Email updates".
  onRequestLogin,
  // Question-page Share: when this header renders on a question page, shareConceptId
  // is the current question and sharePath is its root-to-parent ids. Share then copies
  // the question's deep link (/concept/<id>?path=...) instead of the community link
  // (/c/:slug). On the community root page both are null → the community link.
  shareConceptId = null, sharePath = null,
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

  // Phase 77: contributors (curated). Managed inside the same People overlay.
  const [contributors, setContributors] = useState([]);
  const [newContributor, setNewContributor] = useState('');
  const [contributorError, setContributorError] = useState('');
  // Contributor self-leave (header control, inline confirm).
  const [leaveConfirm, setLeaveConfirm] = useState(false);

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

  // On a question page copy the question's deep link; on the community root copy the
  // community share link. The ?path (root-to-parent ids) is left off when empty, the
  // same form the /concept deep link reads.
  const onQuestionPage = shareConceptId != null;
  const shareUrl = onQuestionPage
    ? (() => {
        const ids = (sharePath || []).filter((n) => n != null);
        const pathStr = ids.join(',');
        return `${window.location.origin}/concept/${shareConceptId}${pathStr ? `?path=${pathStr}` : ''}`;
      })()
    : communitySlug
      ? `${window.location.origin}/c/${communitySlug}`
      : window.location.origin;
  const shareTitle = onQuestionPage
    ? "Copy a link to this question"
    : "Copy this community's share link";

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

  const loadPeople = async () => {
    if (!communitySlug) return;
    setOwnersLoading(true);
    try {
      const res = await communitiesAPI.getCommunityBySlug(communitySlug);
      setOwners(res.data.community.owners || []);
      setContributors(res.data.community.contributors || []);
    } catch {
      setOwners([]);
      setContributors([]);
    } finally {
      setOwnersLoading(false);
    }
  };

  const openOwners = () => {
    setOwnersOpen(true);
    setOwnerError('');
    setContributorError('');
    setNewOwner('');
    setNewContributor('');
    setTransferConfirm(null);
    setRemoveOwnerConfirm(null);
    setLeaveOwnerConfirm(false);
    loadPeople();
  };

  const handleAddOwner = async () => {
    const username = newOwner.trim();
    if (!username || busy) return;
    setBusy(true);
    setOwnerError('');
    try {
      await communitiesAPI.addOwner(communityId, username);
      setNewOwner('');
      await loadPeople();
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
      setRemoveOwnerConfirm(null);
      await loadPeople();
      if (onCommunitiesChanged) onCommunitiesChanged();
    } catch (err) {
      setOwnerError(err.response?.data?.error || 'Could not remove owner');
    } finally {
      setBusy(false);
    }
  };

  // Phase 78b: lead handoff and owner self-leave (inside the People overlay).
  // Only one question is open at a time: asking one clears the other.
  const [transferConfirm, setTransferConfirm] = useState(null); // userId awaiting "Make lead?" confirm
  const [removeOwnerConfirm, setRemoveOwnerConfirm] = useState(null); // userId awaiting "Remove as an owner?" confirm
  // "Yes" appears under part of the "Make lead" button, and a handed-over role cannot be
  // taken back. So it ignores the second click (or tap) of a double click.
  const transferAskedAt = useRef(0);
  const confirmMakeLead = (userId) => {
    if (Date.now() - transferAskedAt.current < 500) return;
    handleMakeLead(userId);
  };
  const [leaveOwnerConfirm, setLeaveOwnerConfirm] = useState(false);

  const handleMakeLead = async (userId) => {
    if (busy) return;
    setBusy(true);
    setOwnerError('');
    try {
      await communitiesAPI.transferLead(communityId, userId);
      setTransferConfirm(null);
      await loadPeople();
      if (onCommunitiesChanged) onCommunitiesChanged();
    } catch (err) {
      setOwnerError(err.response?.data?.error || 'Could not transfer the lead role');
    } finally {
      setBusy(false);
    }
  };

  const handleLeaveOwner = async () => {
    if (busy || currentUserId == null) return;
    setBusy(true);
    setOwnerError('');
    try {
      await communitiesAPI.removeOwner(communityId, currentUserId);
      setLeaveOwnerConfirm(false);
      setOwnersOpen(false);
      if (onPeopleChanged) onPeopleChanged();
      else if (onCommunitiesChanged) onCommunitiesChanged();
    } catch (err) {
      setOwnerError(err.response?.data?.error || 'Could not leave');
    } finally {
      setBusy(false);
    }
  };

  // Phase 77: contributor add/remove (owners only, inside People overlay).
  const handleAddContributor = async () => {
    const username = newContributor.trim();
    if (!username || busy) return;
    setBusy(true);
    setContributorError('');
    try {
      await communitiesAPI.addContributor(communityId, username);
      setNewContributor('');
      await loadPeople();
    } catch (err) {
      setContributorError(err.response?.data?.error || 'Could not add contributor');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveContributor = async (userId) => {
    if (busy) return;
    setBusy(true);
    setContributorError('');
    try {
      await communitiesAPI.removeContributor(communityId, userId);
      await loadPeople();
    } catch (err) {
      setContributorError(err.response?.data?.error || 'Could not remove contributor');
    } finally {
      setBusy(false);
    }
  };

  // Phase 77: a contributor (non-owner) leaving the community themselves.
  const handleLeave = async () => {
    if (busy || currentUserId == null) return;
    setBusy(true);
    try {
      await communitiesAPI.removeContributor(communityId, currentUserId);
      setLeaveConfirm(false);
      if (onPeopleChanged) onPeopleChanged();
      else if (onCommunitiesChanged) onCommunitiesChanged();
    } catch {
      /* leave the button; a transient failure is non-destructive */
    } finally {
      setBusy(false);
    }
  };

  // Phase 78b: am I the lead of this community? (drives the owner-row controls)
  const iAmLead = owners.some((o) => o.userId === currentUserId && o.isLead);

  return (
    <div style={styles.row}>
      <button style={styles.button} onClick={handleShare} title={shareTitle}>
        {shareCopied ? 'Copied!' : 'Share'}
      </button>
      {/* Phase 80c: the weekly "What changed" page — curated communities only, on the
          community page only (not on a question page, where it would read as that
          question's own history). Always shown, even before any change is recorded. */}
      {communityMode === 'curated' && !onQuestionPage && communitySlug && (
        <a href={`/c/${communitySlug}/changes`} style={styles.linkButton} title="See what has changed in this community">
          What changed
        </a>
      )}
      {/* Phase 88: the "Threads" page — curated communities only, on the community page
          only, before "How this graph is made". Always shown, everyone. */}
      {communityMode === 'curated' && !onQuestionPage && communitySlug && (
        <a href={`/c/${communitySlug}/threads`} style={styles.linkButton} title="See how questions travel through this graph">
          Threads
        </a>
      )}
      {/* Phase 87a: the "How this graph is made" page — curated communities only, on the
          community page only, beside "What changed". Always shown, everyone. */}
      {communityMode === 'curated' && !onQuestionPage && communitySlug && (
        <a href={`/c/${communitySlug}/how`} style={styles.linkButton} title="See how this graph is made">
          How this graph is made
        </a>
      )}
      {/* Phase 80a: email updates for the whole community (curated only). */}
      {communityMode === 'curated' && communityId && (
        <FollowButton
          communityId={communityId}
          communityName={communityName}
          isGuest={isGuest}
          onRequestLogin={onRequestLogin}
        />
      )}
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
        <button style={styles.button} onClick={openOwners} title="Manage community owners and contributors">
          People
        </button>
      )}
      {/* Phase 77: a contributor (non-owner) can leave the community. */}
      {communityMode === 'curated' && !isOwner && isContributor && (
        leaveConfirm ? (
          <span style={styles.leaveConfirmRow}>
            <span style={styles.muted}>Leave as a contributor?</span>
            <button style={styles.button} onClick={handleLeave} disabled={busy} title="Leave this community">Yes, leave</button>
            <button style={styles.button} onClick={() => setLeaveConfirm(false)} disabled={busy}>Cancel</button>
          </span>
        ) : (
          <button style={styles.button} onClick={() => setLeaveConfirm(true)} title="Stop being a contributor to this community">
            Leave
          </button>
        )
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
            <div style={styles.modalTitle}>People</div>

            <div style={styles.sectionLabel}>Owners</div>
            {ownersLoading ? (
              <div style={styles.muted}>Loading…</div>
            ) : (
              <div style={styles.ownerList}>
                {owners.map((o) => {
                  const isMe = o.userId === currentUserId;
                  return (
                    <div key={o.userId} style={styles.ownerItem}>
                      <span style={styles.ownerName}>
                        {o.username || '[deleted user]'}
                        {o.orcidId && <OrcidBadge orcidId={o.orcidId} />}
                        {o.isLead && <span style={styles.leadTag}>Lead</span>}
                      </span>
                      <span style={styles.ownerControls}>
                        {/* Lead: Make lead + Remove on OTHER owners. */}
                        {iAmLead && !isMe && (
                          transferConfirm === o.userId ? (
                            <>
                              <span style={styles.muted}>Make lead?</span>
                              <span style={styles.confirmButtons}>
                                <button style={styles.removeBtn} onClick={() => confirmMakeLead(o.userId)} disabled={busy} title="Make this owner the lead">Yes</button>
                                <button style={styles.removeBtn} onClick={() => setTransferConfirm(null)} disabled={busy}>Cancel</button>
                              </span>
                            </>
                          ) : removeOwnerConfirm === o.userId ? (
                            <>
                              <span style={styles.muted}>Remove as an owner?</span>
                              <span style={styles.confirmButtons}>
                                <button style={styles.removeBtn} onClick={() => handleRemoveOwner(o.userId)} disabled={busy} title="Remove this owner">Yes, remove</button>
                                <button style={styles.removeBtn} onClick={() => setRemoveOwnerConfirm(null)} disabled={busy}>Cancel</button>
                              </span>
                            </>
                          ) : (
                            <>
                              <button style={styles.removeBtn} onClick={() => { transferAskedAt.current = Date.now(); setRemoveOwnerConfirm(null); setTransferConfirm(o.userId); }} disabled={busy} title="Make this owner the lead">Make lead</button>
                              <button style={styles.removeBtn} onClick={() => { setTransferConfirm(null); setRemoveOwnerConfirm(o.userId); }} disabled={busy} title="Remove this owner">Remove</button>
                            </>
                          )
                        )}
                        {/* Lead's own row, while other owners exist. */}
                        {iAmLead && isMe && owners.length > 1 && (
                          <span style={styles.muted}>Choose a new lead before leaving.</span>
                        )}
                        {/* A non-lead owner may leave (own row only). */}
                        {!iAmLead && isMe && (
                          leaveOwnerConfirm ? (
                            <>
                              <span style={styles.muted}>Leave as an owner?</span>
                              <span style={styles.confirmButtons}>
                                <button style={styles.removeBtn} onClick={handleLeaveOwner} disabled={busy} title="Leave this community">Yes, leave</button>
                                <button style={styles.removeBtn} onClick={() => setLeaveOwnerConfirm(false)} disabled={busy}>Cancel</button>
                              </span>
                            </>
                          ) : (
                            <button style={styles.removeBtn} onClick={() => setLeaveOwnerConfirm(true)} disabled={busy} title="Leave this community">Leave</button>
                          )
                        )}
                      </span>
                    </div>
                  );
                })}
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

            {/* Phase 77: contributors — can add content and edit/delete their own. */}
            <div style={{ ...styles.sectionLabel, marginTop: '18px' }}>Contributors</div>
            <div style={styles.contributorNote}>
              Contributors add questions and answers and edit or delete what they added. Their additions go live immediately.
            </div>
            {!ownersLoading && (
              <div style={styles.ownerList}>
                {contributors.length === 0 ? (
                  <div style={styles.muted}>No contributors yet.</div>
                ) : contributors.map((c) => (
                  <div key={c.userId} style={styles.ownerItem}>
                    <span style={styles.ownerName}>
                      {c.username || '[deleted user]'}
                      {c.orcidId && <OrcidBadge orcidId={c.orcidId} />}
                    </span>
                    <button
                      style={styles.removeBtn}
                      onClick={() => handleRemoveContributor(c.userId)}
                      disabled={busy}
                      title="Remove this contributor"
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
                value={newContributor}
                onChange={(e) => setNewContributor(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleAddContributor(); }}
                placeholder="Add contributor by username"
                style={styles.input}
              />
              <button
                style={{ ...styles.button, ...(busy ? styles.disabled : {}) }}
                onClick={handleAddContributor}
                disabled={busy}
              >
                Add
              </button>
            </div>
            {contributorError && <div style={styles.error}>{contributorError}</div>}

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
  row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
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
  // An anchor styled exactly like a button (it navigates to another page).
  linkButton: {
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
    textDecoration: 'none',
    display: 'inline-block',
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
    maxHeight: '85vh',
    overflowY: 'auto',
    fontFamily: FONT,
  },
  modalTitle: { fontSize: '18px', color: '#222', marginBottom: '14px' },
  sectionLabel: { fontSize: '14px', color: '#444', fontWeight: '600', marginBottom: '8px', fontFamily: FONT },
  contributorNote: { fontSize: '12px', color: '#888', marginBottom: '8px', fontFamily: FONT },
  leaveConfirmRow: { display: 'flex', alignItems: 'center', gap: '8px' },
  muted: { fontSize: '14px', color: '#888' },
  ownerList: { display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '14px' },
  // Name on the left, controls on the right; the controls go to a second line when
  // the name leaves too little room (long usernames, phones).
  ownerItem: {
    display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '6px',
    padding: '6px 10px', border: '1px solid #e0dcd2', borderRadius: '4px', backgroundColor: '#fffdf9',
  },
  ownerName: { fontSize: '15px', color: '#333', display: 'flex', alignItems: 'center', gap: '6px', marginRight: 'auto', minWidth: 0, overflowWrap: 'anywhere' },
  leadTag: { fontSize: '12px', color: '#888', fontFamily: FONT },
  // "Yes" and "Cancel" never part, so that "Cancel" stays on the right, where the button
  // that asked was: a double click on "Remove" or "Leave" then hits "Cancel".
  confirmButtons: { display: 'inline-flex', alignItems: 'center', gap: '6px' },
  ownerControls: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '6px', whiteSpace: 'nowrap' },
  removeBtn: {
    padding: '3px 10px', fontSize: '13px', fontFamily: FONT,
    backgroundColor: 'transparent', color: '#555', border: '1px solid #ccc',
    borderRadius: '4px', cursor: 'pointer',
  },
  removeBtnDisabled: { opacity: 0.4, cursor: 'default' },
  addRow: { display: 'flex', gap: '8px', marginBottom: '8px' },
  input: {
    flex: 1, minWidth: 0, padding: '8px 10px', fontSize: '14px', fontFamily: FONT,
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
