import React, { useState, useRef, useCallback, useEffect } from 'react';
import { votesAPI, tagsAPI } from '../services/api';
import LinkifiedText from './LinkifiedText';
import EditableField from './EditableField';
import TagChips from './TagChips';
import TagPicker from './TagPicker';
import RaisedByExpander from './RaisedByExpander';
import SamePaperExpander from './SamePaperExpander';
import { NamedWorkLine, BearsOnExpander } from './GraphLinkControls';
import { displayComment } from '../utils/trimRepeatedNamedWork';
import { LINK_AFFIRMATION } from '../config/constants';

const UI_FONT = '"EB Garamond", Georgia, serif';
function fmtUntil(ymd) {
  if (!ymd) return '';
  try { return new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' }); }
  catch (e) { return ymd; }
}

// Phase 87a: "Used in …" on a curated answer — the other curated communities whose
// choices page cites this paper as a "way". Active ones first (up to three, then
// "and N more"); communities that have moved on stand below, with the date.
const UsedInLine = ({ usedIn }) => {
  const [expanded, setExpanded] = useState(false);
  const active = usedIn.filter((u) => u.until == null);
  const moved = usedIn.filter((u) => u.until != null);
  const shownActive = expanded ? active : active.slice(0, 3);
  const moreActive = active.length - shownActive.length;
  const link = (u, key) => (
    <a key={key} href={`/c/${u.slug}/how#${u.key}`} style={usedInStyles.link}>{u.name}</a>
  );
  return (
    <div style={usedInStyles.wrap}>
      {active.length > 0 && (
        <div style={usedInStyles.line}>
          Used in {shownActive.map((u, i) => (
            <React.Fragment key={i}>{i > 0 ? ', ' : ''}{link(u, i)}</React.Fragment>
          ))}
          {moreActive > 0 && (
            <>{' '}<button type="button" style={usedInStyles.more} onClick={() => setExpanded(true)}>and {moreActive} more</button></>
          )}
        </div>
      )}
      {moved.map((u, i) => (
        <div style={usedInStyles.line} key={`m${i}`}>Used before in {link(u, `mv${i}`)}, until {fmtUntil(u.until)}</div>
      ))}
    </div>
  );
};
const usedInStyles = {
  wrap: { marginTop: '4px' },
  line: { fontSize: '12px', color: '#888', fontFamily: UI_FONT, overflowWrap: 'anywhere' },
  link: { color: '#555', textDecoration: 'underline', fontFamily: UI_FONT },
  more: { background: 'transparent', border: 'none', padding: 0, color: '#555', cursor: 'pointer', fontSize: '12px', fontFamily: UI_FONT, textDecoration: 'underline' },
};

// Phase 72b: the answer section rendered inside a question card in curated
// communities. Reader view shows each answer's title (external link), publication
// date, and comment. There are no vote controls here.
// Phase 72c-1: owner management (add / remove / inline click-to-edit of each
// field) is gated behind edit mode. In view mode even owners see read-only answers.
const CardAnswerSection = ({
  answers = [],
  edgeId,
  canManage = false,
  editMode = false,
  isGuest = false,
  onRequestLogin,
  onChanged,
  // Phase 74b: curated answer tags.
  tagGroups = [],
  canEditTags = false,
  onTagsChanged,
  // Phase 83: open a question's card in place. onOpenInPlace(target, sourceCard).
  // sourceCard is the card this answer section belongs to (null on an own page), so
  // Back returns to it.
  onOpenInPlace,
  sourceCard = null,
  // Phase 77: a contributor (non-owner) may ADD answers to any question and
  // edit/delete/tag only answers they added. currentUserId is the viewer's id.
  isContributor = false,
  currentUserId = null,
}) => {
  // Adding an answer is open to owners and contributors in edit mode.
  const canAdd = (canManage || isContributor) && editMode;
  // Editing/removing/tagging a specific answer: owners anything, contributors own.
  const canEditAnswer = (a) =>
    editMode && (canManage || (isContributor && a.addedBy != null && a.addedBy === currentUserId));
  const tagEditable = (a) => canEditTags && canEditAnswer(a);
  // Phase 74b: which answer's tag picker is open (keyed by link id).
  const [tagPickerId, setTagPickerId] = useState(null);
  const answerTagGroups = tagGroups.filter((g) => g.appliesTo === 'answer' || g.appliesTo === 'both');
  useEffect(() => {
    if (tagPickerId == null) return;
    const h = () => setTagPickerId(null);
    window.addEventListener('click', h);
    return () => window.removeEventListener('click', h);
  }, [tagPickerId]);
  const setAnswerTags = async (linkId, groupId, valueIds) => {
    await tagsAPI.setLinkTags(linkId, groupId, valueIds);
    if (onTagsChanged) onTagsChanged();
  };
  const [showForm, setShowForm] = useState(false);
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [comment, setComment] = useState('');
  const [publishedOn, setPublishedOn] = useState('');
  const [publisher, setPublisher] = useState('');
  const [affirmed, setAffirmed] = useState(false);
  const [formError, setFormError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmingId, setConfirmingId] = useState(null);

  // Title preview (same behavior as the open-community add-link form)
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const [previewResult, setPreviewResult] = useState(null);
  const [unsafeUrl, setUnsafeUrl] = useState(false);
  const [unsafeUrlValue, setUnsafeUrlValue] = useState('');
  const lastFetchedUrlRef = useRef('');
  const abortControllerRef = useRef(null);

  const fetchTitlePreview = useCallback((candidate) => {
    const trimmed = (candidate || '').trim();
    if (trimmed === lastFetchedUrlRef.current) return;
    if (!trimmed) return;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
    } catch { return; }

    lastFetchedUrlRef.current = trimmed;
    if (abortControllerRef.current) abortControllerRef.current.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setPreviewLoading(true);
    setPreviewError(false);
    setPreviewResult(null);

    votesAPI.previewTitle(trimmed)
      .then((res) => {
        if (controller.signal.aborted) return;
        const t = res.data.title || '';
        setPreviewResult(t);
        if (t) setTitle(t);
        setPreviewLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err.response?.status === 403 && err.response?.data?.code === 'unsafe_url') {
          setUnsafeUrl(true);
          setUnsafeUrlValue(trimmed);
          setPreviewLoading(false);
          return;
        }
        setPreviewError(true);
        setPreviewLoading(false);
      });
  }, []);

  const resetForm = () => {
    setShowForm(false);
    setUrl(''); setTitle(''); setComment(''); setPublishedOn(''); setPublisher('');
    setAffirmed(false); setFormError(null); setSubmitting(false);
    setPreviewResult(null); setPreviewError(false); setPreviewLoading(false);
    setUnsafeUrl(false); setUnsafeUrlValue('');
    lastFetchedUrlRef.current = '';
    if (abortControllerRef.current) abortControllerRef.current.abort();
  };

  const handleAdd = async () => {
    if (submitting) return;
    const trimmed = url.trim();
    if (!trimmed) { setFormError('A URL is required.'); return; }
    if (!/^https?:\/\/.+/i.test(trimmed)) { setFormError('URL must start with http:// or https://'); return; }
    if (!publishedOn) { setFormError('A publication date is required.'); return; }
    if (!publisher.trim()) { setFormError('A publication venue is required.'); return; }
    setFormError(null);
    setSubmitting(true);
    try {
      await votesAPI.addWebLink(edgeId, trimmed, title.trim() || undefined, comment.trim() || undefined, publishedOn, publisher.trim());
      resetForm();
      if (onChanged) onChanged();
    } catch (err) {
      setSubmitting(false);
      if (err.response?.status === 403 && err.response?.data?.code === 'unsafe_url') {
        setUnsafeUrl(true);
        setUnsafeUrlValue(trimmed);
        return;
      }
      setFormError(err.response?.data?.error || 'Failed to add answer');
    }
  };

  const handleRemove = async (answerId) => {
    try {
      await votesAPI.removeWebLink(answerId);
      setConfirmingId(null);
      if (onChanged) onChanged();
    } catch (err) {
      setFormError(err.response?.data?.error || 'Failed to remove answer');
      setConfirmingId(null);
    }
  };

  // Phase 72c-1: save a single edited field. Throws on failure so EditableField
  // keeps the field open and shows the error inline.
  const handleEditField = async (answerId, patch) => {
    await votesAPI.editWebLink(answerId, patch);
    if (onChanged) onChanged();
  };

  const hasAnswers = answers && answers.length > 0;
  // Reader (or owner in view mode) with no answers: render nothing. The add
  // affordance appears only in edit mode.
  if (!hasAnswers && !canAdd) return null;

  return (
    <div style={styles.wrap} onClick={(e) => e.stopPropagation()}>
      {hasAnswers && (
        <div style={styles.list}>
          {answers.map((a) => (
            <div key={a.id} id={`answer-${a.id}`} style={styles.answerRow}>
              <div style={styles.answerTopRow}>
                {canEditAnswer(a) ? (
                  <EditableField
                    value={a.title || ''}
                    onSave={(v) => handleEditField(a.id, { title: v })}
                    placeholder="Title"
                    inputStyle={{ fontSize: '14px', width: '100%', fontFamily: '"EB Garamond", Georgia, serif' }}
                    displayStyle={styles.answerTitle}
                  >
                    {a.title || a.url}
                  </EditableField>
                ) : a.url ? (
                  <a
                    href={a.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={styles.answerTitle}
                  >
                    {a.title || a.url}
                  </a>
                ) : (
                  <span style={styles.answerTitle}>{a.title}</span>
                )}
              </div>
              {canEditAnswer(a) ? (
                <div style={styles.answerMetaEdit}>
                  <EditableField
                    value={a.publisher || ''}
                    onSave={(v) => handleEditField(a.id, { publisher: v })}
                    placeholder="Journal, book, or outlet"
                    inputStyle={{ fontSize: '12px', width: '100%', fontFamily: '"EB Garamond", Georgia, serif' }}
                    displayStyle={styles.answerDate}
                  >
                    {a.publisher || 'set publication'}
                  </EditableField>
                  <span style={styles.answerMetaSep}>·</span>
                  <EditableField
                    value={a.publishedOn || ''}
                    type="date"
                    onSave={(v) => handleEditField(a.id, { publishedOn: v })}
                    inputStyle={{ fontSize: '12px', fontFamily: '"EB Garamond", Georgia, serif' }}
                    displayStyle={styles.answerDate}
                  >
                    {a.publishedOn || 'set date'}
                  </EditableField>
                  {/* Phase 85b: Code link, read-only even in edit mode. */}
                  {a.codeUrl && (
                    <>
                      <span style={styles.answerMetaSep}>·</span>
                      <a href={a.codeUrl} target="_blank" rel="noopener noreferrer" style={styles.codeLink}>Code</a>
                    </>
                  )}
                </div>
              ) : (
                (a.publisher || a.publishedOn || a.codeUrl) && (
                  <div style={styles.answerDate}>
                    {[a.publisher, a.publishedOn].filter(Boolean).join(' · ')}
                    {/* Phase 85b: Code link, after the same separator. */}
                    {a.codeUrl && (
                      <>
                        {(a.publisher || a.publishedOn) ? ' · ' : ''}
                        <a href={a.codeUrl} target="_blank" rel="noopener noreferrer" style={styles.codeLink}>Code</a>
                      </>
                    )}
                  </div>
                )
              )}
              {/* Phase 85e: where in the paper this answer comes from, one muted line
                  below the publication and date. A place to look, shown as it is (both
                  view and edit mode; read-only). Nothing shown when empty. */}
              {a.sourceLocation && (
                <div style={styles.sourceLocation}>In the paper: {a.sourceLocation}</div>
              )}
              {tagGroups.length > 0 && ((a.tagValueIds && a.tagValueIds.length > 0) || tagEditable(a)) && (
                <div style={styles.tagRow} onClick={(e) => e.stopPropagation()}>
                  <TagChips groups={tagGroups} valueIds={a.tagValueIds || []} />
                  {tagEditable(a) && (
                    <div style={styles.tagPickerWrap}>
                      <button
                        type="button"
                        style={styles.tagEditBtn}
                        title="Edit this answer's tags"
                        onClick={(e) => { e.stopPropagation(); setTagPickerId(tagPickerId === a.id ? null : a.id); }}
                      >Tags</button>
                      {tagPickerId === a.id && (
                        <TagPicker
                          groups={answerTagGroups}
                          valueIds={a.tagValueIds || []}
                          onSetGroup={(groupId, valueIds) => setAnswerTags(a.id, groupId, valueIds)}
                          onClose={() => setTagPickerId(null)}
                          title="Answer tags"
                        />
                      )}
                    </div>
                  )}
                </div>
              )}
              {canEditAnswer(a) && (
                <div style={styles.answerUrlRow}>
                  <span style={styles.answerUrlLabel}>URL </span>
                  <EditableField
                    value={a.url || ''}
                    onSave={(v) => handleEditField(a.id, { url: v })}
                    placeholder="https://..."
                    inputStyle={{ fontSize: '12px', width: '100%', fontFamily: '"EB Garamond", Georgia, serif' }}
                    displayStyle={styles.answerUrlText}
                  />
                </div>
              )}
              {canEditAnswer(a) ? (
                <div style={styles.answerCommentEdit}>
                  <EditableField
                    value={a.comment || ''}
                    type="textarea"
                    onSave={(v) => handleEditField(a.id, { comment: v })}
                    placeholder="Comment"
                    inputStyle={{ fontSize: '13px', width: '100%', fontFamily: '"EB Garamond", Georgia, serif', resize: 'vertical' }}
                    displayStyle={styles.answerComment}
                    emptyLabel="add comment"
                  >
                    {a.comment || 'add comment'}
                  </EditableField>
                </div>
              ) : (
                // Phase 85b: a named work shown on its own line below is not repeated
                // in the comment. displayComment drops the trailing "Conflicts with:"/
                // "Repeats:" sentence AS SHOWN only; the stored comment is unchanged
                // (edit mode above uses the full a.comment).
                (() => { const shown = displayComment(a.comment, a.namedWorks); return shown
                  ? <LinkifiedText text={shown} lines={3} style={styles.answerComment} /> : null; })()
              )}
              {/* Phase 85b: the earlier work this answer disputes/replicates, directly
                  below the comment (both view and edit mode; read-only). */}
              {(a.namedWorks || []).map((w) => (
                <NamedWorkLine
                  key={w.id}
                  work={w}
                  onOpenQuestion={(q) => onOpenInPlace && onOpenInPlace(
                    { conceptId: q.conceptId, path: q.graphPath || [], answerId: q.linkId != null ? q.linkId : null },
                    sourceCard
                  )}
                />
              ))}
              {/* Phase 83b: the other questions this paper answers (everyone). */}
              {a.samePaperCount > 0 && (
                <SamePaperExpander
                  linkId={a.id}
                  count={a.samePaperCount}
                  onOpenQuestion={(q) => onOpenInPlace && onOpenInPlace(
                    { conceptId: q.conceptId, path: q.graphPath || [], answerId: q.linkId != null ? q.linkId : null },
                    sourceCard
                  )}
                />
              )}
              {/* Phase 85b: later work that bears on this (earlier) answer, and this
                  (later) answer's bearing on earlier ones. */}
              {a.laterCount > 0 && (
                <BearsOnExpander
                  linkId={a.id}
                  direction="later"
                  count={a.laterCount}
                  onOpenAnswer={(it) => onOpenInPlace && onOpenInPlace(
                    { conceptId: it.conceptId, path: it.graphPath || [], answerId: it.linkId != null ? it.linkId : null },
                    sourceCard
                  )}
                />
              )}
              {a.bearsOnCount > 0 && (
                <BearsOnExpander
                  linkId={a.id}
                  direction="earlier"
                  count={a.bearsOnCount}
                  onOpenAnswer={(it) => onOpenInPlace && onOpenInPlace(
                    { conceptId: it.conceptId, path: it.graphPath || [], answerId: it.linkId != null ? it.linkId : null },
                    sourceCard
                  )}
                />
              )}
              {/* Phase 75b: the open questions this answer raised (everyone). */}
              {a.raisedCount > 0 && (
                <RaisedByExpander
                  count={a.raisedCount}
                  questions={a.raisedQuestions || []}
                  onOpenQuestion={(cid, gp) => onOpenInPlace && onOpenInPlace(
                    { conceptId: cid, path: gp || [], answerId: null },
                    sourceCard
                  )}
                />
              )}
              {/* Phase 87a: other curated communities whose choices cite this paper. */}
              {Array.isArray(a.usedIn) && a.usedIn.length > 0 && <UsedInLine usedIn={a.usedIn} />}
              {/* Phase 77: attribution for an answer added by a contributor. */}
              {a.addedByUsername && !canEditAnswer(a) && (
                <div style={styles.addedBy}>Added by {a.addedByUsername}</div>
              )}
              {canEditAnswer(a) && (
                <div style={styles.answerActions}>
                  {confirmingId === a.id ? (
                    <>
                      <span style={styles.confirmPrompt}>Remove this answer?</span>
                      <button type="button" onClick={() => handleRemove(a.id)} style={styles.actionBtn}>Yes</button>
                      <button type="button" onClick={() => setConfirmingId(null)} style={styles.actionBtnMuted}>No</button>
                    </>
                  ) : (
                    <button type="button" onClick={() => setConfirmingId(a.id)} style={styles.actionBtnMuted}>Remove</button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {canAdd && !showForm && (
        <div style={styles.addRow}>
          <button type="button" onClick={() => setShowForm(true)} style={styles.addBtn}>+ Add answer</button>
        </div>
      )}

      {canAdd && showForm && (
        <div style={styles.form}>
          <input
            type="text"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setFormError(null);
              if (unsafeUrl && e.target.value.trim() !== unsafeUrlValue) { setUnsafeUrl(false); setUnsafeUrlValue(''); }
            }}
            onBlur={() => fetchTitlePreview(url)}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData('text');
              setTimeout(() => fetchTitlePreview(pasted), 0);
            }}
            placeholder="https://..."
            style={styles.input}
          />
          {unsafeUrl && (
            <div style={styles.unsafeUrlError}>This URL was flagged by Google Safe Browsing as potentially unsafe. It cannot be posted to Orca.</div>
          )}
          {!unsafeUrl && previewLoading && <div style={styles.previewStatus}>Fetching title...</div>}
          {!unsafeUrl && previewError && <div style={styles.previewStatus}>Couldn't fetch title — you can enter one manually</div>}
          {!unsafeUrl && previewResult && !previewLoading && <div style={styles.previewBox}>{previewResult}</div>}
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Title (optional — auto-fetched if empty)"
            style={styles.input}
          />
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Comment (optional)"
            style={styles.textarea}
            rows={2}
          />
          <div style={styles.metaRow}>
            <label style={styles.dateLabel}>
              <span style={styles.dateLabelText}>Published in</span>
              <input
                type="text"
                value={publisher}
                onChange={(e) => { setPublisher(e.target.value); setFormError(null); }}
                placeholder="Journal, book, or outlet"
                style={styles.publisherInput}
              />
            </label>
            <label style={styles.dateLabel}>
              <span style={styles.dateLabelText}>Publication date</span>
              <input
                type="date"
                value={publishedOn}
                onChange={(e) => { setPublishedOn(e.target.value); setFormError(null); }}
                style={styles.dateInput}
              />
            </label>
          </div>
          {formError && <div style={styles.formError}>{formError}</div>}
          <label style={styles.affirmLabel}>
            <input type="checkbox" checked={affirmed} onChange={(e) => setAffirmed(e.target.checked)} style={styles.affirmCheckbox} />
            <span style={styles.affirmText}>{LINK_AFFIRMATION}</span>
          </label>
          <div style={styles.formButtons}>
            <button
              type="button"
              disabled={!(affirmed && !unsafeUrl && !submitting)}
              onClick={affirmed && !unsafeUrl && !submitting ? handleAdd : undefined}
              style={affirmed && !unsafeUrl && !submitting ? styles.saveBtn : { ...styles.saveBtn, opacity: 0.4, cursor: 'default' }}
            >
              {submitting ? 'Adding…' : 'Add'}
            </button>
            <button type="button" onClick={resetForm} style={styles.cancelBtn}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
};

const FONT = '"EB Garamond", Georgia, serif';

const styles = {
  wrap: { borderTop: '1px solid #eee', padding: '12px 20px', backgroundColor: '#fafafa', fontFamily: FONT, cursor: 'default' },
  list: { display: 'flex', flexDirection: 'column', gap: '10px' },
  answerRow: { transition: 'background-color 0.2s', borderRadius: '3px' },
  answerTopRow: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px' },
  answerTitle: { fontSize: '14px', color: '#333', textDecoration: 'underline', fontFamily: FONT, overflowWrap: 'anywhere', wordBreak: 'break-word' },
  answerDate: { fontSize: '12px', color: '#888', fontFamily: FONT, marginTop: '2px', overflowWrap: 'anywhere', wordBreak: 'break-word' },
  answerMetaEdit: { display: 'flex', alignItems: 'baseline', gap: '6px', marginTop: '2px', flexWrap: 'wrap' },
  answerMetaSep: { fontSize: '12px', color: '#aaa', fontFamily: FONT },
  codeLink: { fontSize: '12px', color: '#888', fontFamily: FONT, textDecoration: 'underline' },
  sourceLocation: { fontSize: '12px', color: '#888', fontFamily: FONT, marginTop: '2px', overflowWrap: 'anywhere', wordBreak: 'break-word' },
  answerComment: { fontSize: '13px', color: '#555', fontFamily: FONT, lineHeight: 1.4, marginTop: '3px', overflowWrap: 'anywhere', wordBreak: 'break-word' },
  answerUrlRow: { display: 'flex', alignItems: 'baseline', gap: '4px', marginTop: '3px' },
  answerUrlLabel: { fontSize: '11px', color: '#999', fontFamily: FONT, flexShrink: 0 },
  answerUrlText: { fontSize: '12px', color: '#777', fontFamily: FONT, overflowWrap: 'anywhere', wordBreak: 'break-word' },
  answerCommentEdit: { marginTop: '3px' },
  addedBy: { fontSize: '12px', color: '#999', fontFamily: FONT, marginTop: '3px' },
  tagRow: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px', marginTop: '4px' },
  tagPickerWrap: { position: 'relative' },
  tagEditBtn: { fontSize: '11px', color: '#777', fontFamily: FONT, border: '1px solid #cfc9bd', borderRadius: '10px', padding: '1px 8px', backgroundColor: 'white', cursor: 'pointer' },
  answerActions: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '4px' },
  confirmPrompt: { fontSize: '12px', color: '#666', fontFamily: FONT },
  // Link-style buttons: reset the native button chrome so they render as the
  // plain underlined text they were as spans, but stay keyboard-accessible.
  actionBtn: { fontSize: '12px', color: '#333', cursor: 'pointer', fontFamily: FONT, textDecoration: 'underline', border: 'none', background: 'none', padding: 0 },
  actionBtnMuted: { fontSize: '12px', color: '#999', cursor: 'pointer', fontFamily: FONT, textDecoration: 'underline', border: 'none', background: 'none', padding: 0 },
  addRow: { marginTop: '10px' },
  addBtn: { fontSize: '13px', color: '#999', cursor: 'pointer', fontFamily: FONT, textDecoration: 'underline', border: 'none', background: 'none', padding: 0 },
  form: { marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '6px' },
  input: { width: '100%', fontFamily: FONT, fontSize: '13px', color: '#333', backgroundColor: '#faf9f6', border: '1px solid #e0d9cf', borderRadius: '3px', padding: '6px 8px', outline: 'none', boxSizing: 'border-box' },
  textarea: { width: '100%', fontFamily: FONT, fontSize: '13px', color: '#333', backgroundColor: '#faf9f6', border: '1px solid #e0d9cf', borderRadius: '3px', padding: '6px 8px', resize: 'vertical', outline: 'none', boxSizing: 'border-box' },
  metaRow: { display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center' },
  dateLabel: { display: 'flex', alignItems: 'center', gap: '8px' },
  dateLabelText: { fontSize: '12px', color: '#666', fontFamily: FONT, flexShrink: 0 },
  dateInput: { fontFamily: FONT, fontSize: '13px', color: '#333', backgroundColor: '#faf9f6', border: '1px solid #e0d9cf', borderRadius: '3px', padding: '5px 8px', outline: 'none' },
  publisherInput: { fontFamily: FONT, fontSize: '13px', color: '#333', backgroundColor: '#faf9f6', border: '1px solid #e0d9cf', borderRadius: '3px', padding: '5px 8px', outline: 'none', minWidth: '160px' },
  formError: { fontSize: '12px', color: '#c44', fontFamily: FONT },
  unsafeUrlError: { fontSize: '12px', color: '#c44', fontFamily: FONT, backgroundColor: '#fdf0f0', padding: '8px 10px', borderRadius: '3px', lineHeight: 1.4 },
  previewStatus: { fontSize: '11px', color: '#999', fontFamily: FONT },
  previewBox: { fontSize: '12px', color: '#555', fontFamily: FONT, backgroundColor: '#f0ede8', padding: '6px 8px', borderRadius: '3px', lineHeight: 1.4, overflowWrap: 'anywhere', wordBreak: 'break-word' },
  affirmLabel: { display: 'flex', alignItems: 'flex-start', gap: '8px', cursor: 'pointer', marginTop: '4px' },
  affirmCheckbox: { marginTop: '3px', flexShrink: 0 },
  affirmText: { fontSize: '11px', color: '#666', fontFamily: FONT, lineHeight: 1.4 },
  formButtons: { display: 'flex', gap: '10px', marginTop: '4px' },
  saveBtn: { fontSize: '12px', color: '#333', cursor: 'pointer', fontFamily: FONT, border: '1px solid #e0d9cf', padding: '2px 10px', borderRadius: '3px', backgroundColor: '#faf9f6' },
  cancelBtn: { fontSize: '12px', color: '#999', cursor: 'pointer', fontFamily: FONT, border: 'none', background: 'none', padding: 0 },
};

export default CardAnswerSection;
