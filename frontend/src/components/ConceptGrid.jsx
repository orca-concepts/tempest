import React, { useState, useEffect } from 'react';
import { getSetColor } from './VoteSetBar';
import { tagsAPI } from '../services/api';
import CardAnswerSection from './CardAnswerSection';
import CardLinksSection from './CardLinksSection';
import EditableField from './EditableField';
import FeedbackPanel from './FeedbackPanel';
import TagChips from './TagChips';
import TagPicker from './TagPicker';
import RaisedByLine from './RaisedByLine';
import { DrawnFromExpander } from './GraphLinkControls';
import RaisedByPanel from './RaisedByPanel';

// Phase 72e-1: page-with-pencil feedback icon (inline SVG, not an emoji).
const FeedbackIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    style={{ display: 'block' }}>
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8" />
    <path d="M8 8h5M8 12h3" />
    <path d="M19 12.5l2.5 2.5-4.5 4.5H14.5v-2.5l4.5-4.5z" />
  </svg>
);

const ConceptGrid = ({
  concepts,
  onConceptClick,
  onVote,
  onSwapClick,
  onCompareChildren,
  onNestUnderSibling,
  onFlag,
  onUnflag,
  onNavigateNested,
  // Phase 83: open a question's card in place. onOpenInPlace(target, sourceCard).
  onOpenInPlace,
  nestMode = false,
  // Phase 73: curated restructure selection (edit mode). Reuses selectedEdgeIds /
  // onToggleSelect; onUngroup(concept) opens the ungroup confirm for a card.
  restructureMode = false,
  onUngroup,
  selectedEdgeIds = null,
  onToggleSelect,
  showVotes = false,
  showAttributeBadge = false,
  path = [],
  edgeToSets = {},
  tierLabel = null,
  // Phase 72b: curated communities show an answer section inside each card.
  showAnswers = false,
  canManageAnswers = false,
  onAnswersChanged,
  // Phase 72f: open communities show an in-card link section (top link + expand).
  // showLinks enables it; canAddLink allows the expanded add-link form; voteSets
  // feeds LinkCard vote-set dots; onLinksChanged is a SILENT refresh so expanded
  // panels are not unmounted; onOpenConceptTab powers "other instances" navigation.
  showLinks = false,
  canAddLink = false,
  voteSets = [],
  onLinksChanged,
  onOpenConceptTab,
  isGuest = false,
  onRequestLogin,
  // Phase 72c-1: curated edit mode. onRename(conceptId, newName) and
  // onDeleteEdge(edgeId) must return promises that reject on failure.
  editMode = false,
  onRename,
  onDeleteEdge,
  // Phase 72e-1: curated reader feedback. showFeedback enables the per-card icon;
  // currentUserId is the viewer's id (owner controls come from canManageAnswers).
  // onFeedbackChanged refreshes the card's open count WITHOUT a full-page reload,
  // so the open panel is not unmounted (falls back to onAnswersChanged).
  showFeedback = false,
  currentUserId = null,
  onFeedbackChanged,
  // Phase 86a: an owner accepted a suggestion → bubble to AppShell (tab labels + a
  // reload of mounted tabs showing the question).
  onFeedbackAccepted,
  // Phase 72e-2: inbox navigation can request a specific card's feedback panel.
  autoOpenFeedbackEdgeId = null,
  onFeedbackAutoOpened,
  // Phase 74b: curated tags. tagGroups is the community's group list (resolves
  // chips + feeds the Edit-mode picker). canEditTags gates the picker (curated
  // owner in edit mode). onTagsChanged refreshes after a set (silent reload).
  tagGroups = [],
  canEditTags = false,
  onTagsChanged,
  // Phase 75b: raised-by (curated). communityId feeds the owner papers picker;
  // rows carry raisedBy / answers carry raisedQuestions from the API.
  communityId = null,
  // Phase 77: a contributor (non-owner) may edit/delete/tag/raised-by ONLY their
  // own items. canManageAnswers stays owner-only (manage anything); this adds the
  // per-card own-item path. Rows carry `created_by`; answers carry `addedBy`.
  isContributor = false,
  // Phase 85d: approaches in colour. sectionHeading (a node) renders above the grid
  // when this grid is one approach section; cardApproaches(concept) returns the
  // approaches to show as a dot+name line on a card (already filtered for the
  // section — the section's own approach is omitted by the caller). Both optional:
  // without them nothing changes (the root page and open communities are untouched).
  sectionHeading = null,
  cardApproaches = null,
}) => {
  // Phase 77: can the viewer manage THIS card (rename, delete, tag, raised-by)?
  // Owners manage anything; a contributor only their own questions.
  const canManageCard = (concept) =>
    canManageAnswers || (isContributor && concept.created_by != null && concept.created_by === currentUserId);
  // Phase 74b: which card's tag picker is open (keyed by edge_id).
  const [tagPickerEdgeId, setTagPickerEdgeId] = useState(null);
  const questionTagGroups = tagGroups.filter((g) => g.appliesTo === 'question' || g.appliesTo === 'both');
  const setEdgeTags = async (edgeId, groupId, valueIds) => {
    await tagsAPI.setEdgeTags(edgeId, groupId, valueIds);
    if (onTagsChanged) onTagsChanged();
  };
  // Phase 72e-1: which card's feedback panel is open (keyed by edge_id).
  const [feedbackEdgeId, setFeedbackEdgeId] = useState(null);

  // Phase 72e-2: open a card's feedback panel on request (from the owner inbox),
  // once that card is present in this grid.
  useEffect(() => {
    if (autoOpenFeedbackEdgeId == null) return;
    if (!concepts.some((c) => c.edge_id === autoOpenFeedbackEdgeId)) return;
    setFeedbackEdgeId(autoOpenFeedbackEdgeId);
    if (onFeedbackAutoOpened) onFeedbackAutoOpened();
  }, [autoOpenFeedbackEdgeId, concepts]); // eslint-disable-line react-hooks/exhaustive-deps
  // Which card's delete confirm is open (keyed by edge_id), and any delete error.
  const [confirmingDeleteId, setConfirmingDeleteId] = useState(null);
  const [deleteError, setDeleteError] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  const handleConfirmDelete = async (edgeId) => {
    if (deletingId) return;
    setDeletingId(edgeId);
    setDeleteError(null);
    try {
      await onDeleteEdge(edgeId);
      setConfirmingDeleteId(null);
    } catch (err) {
      setDeleteError(err?.response?.data?.error || 'Could not delete this question');
    } finally {
      setDeletingId(null);
    }
  };
  const isSelected = (edgeId) =>
    !!(selectedEdgeIds && (selectedEdgeIds.has ? selectedEdgeIds.has(edgeId) : selectedEdgeIds.includes(edgeId)));

  // Phase 14a: Right-click context menu for concept diffing
  const [contextMenu, setContextMenu] = useState(null);
  // Phase 69: which card's nested-location picker is open (keyed by edge_id)
  const [openNested, setOpenNested] = useState(null);

  // Close the nested-location picker on any outside click
  useEffect(() => {
    if (openNested == null) return;
    const handleClick = () => setOpenNested(null);
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, [openNested]);

  // Phase 74b: close the tag picker on any outside click.
  useEffect(() => {
    if (tagPickerEdgeId == null) return;
    const handleClick = () => setTagPickerEdgeId(null);
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, [tagPickerEdgeId]);

  const handleCardContextMenu = (e, child) => {
    e.preventDefault();
    e.stopPropagation();
    if (!onCompareChildren && !onNestUnderSibling && !onFlag) return;
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      child
    });
  };

  // Close context menu on click anywhere
  useEffect(() => {
    if (!contextMenu) return;
    const handleClick = () => setContextMenu(null);
    window.addEventListener('click', handleClick);
    return () => window.removeEventListener('click', handleClick);
  }, [contextMenu]);

  return (
    <>
      {tierLabel && (
        <div style={styles.tierHeader}>
          {tierLabel}
        </div>
      )}
      {sectionHeading}
      <div style={styles.grid}>
        {concepts.map((concept) => {
          // Get vote set dots for this edge
          const setIndices = edgeToSets[concept.edge_id] || [];
          
          // Is the tab picker open for this concept?
          const showingTabPicker = false; // Tab picker removed in Phase 7c overhaul

          return (
            <div
              key={concept.edge_id || concept.id}
              id={concept.edge_id != null ? `qcard-${concept.edge_id}` : undefined}
              style={{
                ...styles.card,
                ...(editMode ? styles.cardEdit : {}),
                ...(((nestMode || restructureMode) && isSelected(concept.edge_id)) ? styles.cardSelected : {}),
              }}
            >
              <div
                style={styles.cardContent}
                onClick={() => {
                  if (nestMode) {
                    if (onToggleSelect) onToggleSelect(concept.edge_id);
                  } else {
                    onConceptClick(concept.id);
                  }
                }}
                onContextMenu={(e) => handleCardContextMenu(e, concept)}
              >
                {nestMode && (
                  <label
                    style={styles.nestCheckboxRow}
                    onClick={(e) => { e.stopPropagation(); if (onToggleSelect) onToggleSelect(concept.edge_id); }}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected(concept.edge_id)}
                      readOnly
                      style={styles.nestCheckbox}
                    />
                    <span style={styles.nestCheckboxLabel}>
                      {isSelected(concept.edge_id) ? 'Selected to nest' : 'Select to nest'}
                    </span>
                  </label>
                )}
                {/* Phase 73: restructure selection checkbox (top-left), curated edit mode. */}
                {restructureMode && (
                  <label
                    style={styles.restructureCheckboxRow}
                    onClick={(e) => { e.stopPropagation(); if (onToggleSelect) onToggleSelect(concept.edge_id); }}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected(concept.edge_id)}
                      readOnly
                      style={styles.nestCheckbox}
                    />
                    <span style={styles.nestCheckboxLabel}>
                      {isSelected(concept.edge_id) ? 'Selected' : 'Select'}
                    </span>
                  </label>
                )}
                <div style={styles.nameRow}>
                  <h3 style={styles.conceptName}>
                    {editMode && onRename && canManageCard(concept) ? (
                      <EditableField
                        value={concept.name}
                        onSave={(newName) => onRename(concept.id, newName)}
                        inputStyle={{ fontSize: '18px', width: '100%', fontFamily: '"EB Garamond", Georgia, serif' }}
                        displayStyle={{ color: '#333' }}
                      />
                    ) : (
                      concept.name
                    )}
                  </h3>
                  {editMode && onDeleteEdge && canManageCard(concept) && (
                    <button
                      type="button"
                      style={styles.deleteBtn}
                      title="Delete this question"
                      onClick={(e) => { e.stopPropagation(); setDeleteError(null); setConfirmingDeleteId(concept.edge_id); }}
                    >✕</button>
                  )}
                  {setIndices.length > 0 && (
                    <div style={styles.dotsContainer}>
                      {setIndices.map((setIndex) => {
                        const color = getSetColor(setIndex);
                        return (
                          <span
                            key={setIndex}
                            style={{
                              ...styles.dot,
                              backgroundColor: color.hex,
                            }}
                            title={`${color.name} vote set`}
                          />
                        );
                      })}
                    </div>
                  )}
                  {onNavigateNested && concept.nestedLocations && concept.nestedLocations.length > 0 && (
                    <div style={styles.nestedFlagWrap}>
                      <span
                        style={styles.nestedFlag}
                        title={
                          concept.nestedLocations.length === 1
                            ? `Also nested deeper under ${concept.nestedLocations[0].parentName} — click to go there`
                            : `Also nested deeper under ${concept.nestedLocations.length} questions — click to choose`
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          if (concept.nestedLocations.length === 1) {
                            onNavigateNested(concept.id, concept.nestedLocations[0].graphPath);
                          } else {
                            setOpenNested(openNested === concept.edge_id ? null : concept.edge_id);
                          }
                        }}
                      >
                        {'↘'}
                      </span>
                      {openNested === concept.edge_id && (
                        <div style={styles.nestedPicker} onClick={(e) => e.stopPropagation()}>
                          {concept.nestedLocations.map((loc) => (
                            <div
                              key={loc.edgeId}
                              style={styles.nestedPickerItem}
                              onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#f0ece4')}
                              onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenNested(null);
                                onNavigateNested(concept.id, loc.graphPath);
                              }}
                            >
                              under {loc.parentName}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {/* Phase 85d: the card's approaches (dot + name), below the question
                    text and above the counts. Not a button. Omitted in a section of
                    its own approach (the caller filters). */}
                {(() => {
                  const aps = cardApproaches ? cardApproaches(concept) : null;
                  if (!aps || aps.length === 0) return null;
                  return (
                    <div style={styles.cardApproaches}>
                      {aps.map((ap) => (
                        <span key={ap.id} style={styles.cardApproachItem}>
                          <span aria-hidden="true" style={{ ...styles.cardApproachDot, backgroundColor: ap.color }} />
                          <span style={styles.cardApproachName}>{ap.name}</span>
                        </span>
                      ))}
                    </div>
                  );
                })()}
                {(() => {
                  // Phase 74a: "N sub-questions · M papers/links". The descendant
                  // count (distinct URLs across the question and everything beneath
                  // it) is "papers" in curated communities, "links" in open ones.
                  // A zero count shows only when the card has sub-questions; a leaf
                  // with nothing shows nothing.
                  const subQ = Number(concept.child_count || 0);
                  const descCount = concept.descendantLinkCount != null
                    ? Number(concept.descendantLinkCount) : null;
                  const noun = showAnswers ? 'paper' : 'link';
                  const subText = subQ > 0
                    ? `${subQ} ${subQ === 1 ? 'sub-question' : 'sub-questions'}`
                    : null;
                  let countText = null;
                  if (subQ > 0) {
                    const c = descCount != null ? descCount : 0;
                    countText = `${c} ${c === 1 ? noun : noun + 's'}`;
                  } else if (descCount != null && descCount > 0) {
                    countText = `${descCount} ${descCount === 1 ? noun : noun + 's'}`;
                  }
                  // Phase 76: in curated communities, the most recent paper date
                  // (newest of own and any descendant answer) after the counts.
                  const dateText = (showAnswers && concept.sortDate)
                    ? `most recent paper ${concept.sortDate}` : null;
                  const parts = [subText, countText, dateText].filter(Boolean);
                  if (parts.length === 0) return null;
                  return (
                    <div style={styles.childCount}>{parts.join(' · ')}</div>
                  );
                })()}
                {/* Phase 77: attribution for a question added by a contributor. */}
                {concept.addedByUsername && (
                  <div style={styles.addedBy}>Added by {concept.addedByUsername}</div>
                )}
                {/* Phase 74b: tag chips (question/edge tags) below the count, and
                    an Edit-mode Tags picker (curated owners). */}
                {tagGroups.length > 0 && (concept.tagValueIds || (canEditTags && canManageCard(concept))) && (
                  <div style={styles.tagRow} onClick={(e) => e.stopPropagation()}>
                    <TagChips groups={tagGroups} valueIds={concept.tagValueIds || []} />
                    {canEditTags && canManageCard(concept) && (
                      <div style={styles.tagPickerWrap}>
                        <button
                          type="button"
                          style={styles.tagEditBtn}
                          title="Edit this question's tags"
                          onClick={(e) => { e.stopPropagation(); setTagPickerEdgeId(tagPickerEdgeId === concept.edge_id ? null : concept.edge_id); }}
                        >Tags</button>
                        {tagPickerEdgeId === concept.edge_id && (
                          <TagPicker
                            groups={questionTagGroups}
                            valueIds={concept.tagValueIds || []}
                            onSetGroup={(groupId, valueIds) => setEdgeTags(concept.edge_id, groupId, valueIds)}
                            onClose={() => setTagPickerEdgeId(null)}
                            title="Question tags"
                          />
                        )}
                      </div>
                    )}
                  </div>
                )}
                {/* Phase 75b: raised-by line (everyone) + owner editor (edit mode).
                    Phase 85b: "Drawn from N questions" (everyone), after raised-by. */}
                {showAnswers && ((concept.raisedBy && concept.raisedBy.length > 0) || concept.drawnFromCount > 0 || (canEditTags && communityId && canManageCard(concept))) && (
                  <div style={styles.raisedByRow} onClick={(e) => e.stopPropagation()}>
                    <RaisedByLine
                      items={concept.raisedBy || []}
                      onOpenPaper={(it) => onOpenInPlace && onOpenInPlace(
                        { conceptId: it.conceptId, path: it.graphPath || [], answerId: it.linkId != null ? it.linkId : null },
                        { conceptId: concept.id, path: concept.graph_path || [] }
                      )}
                    />
                    <DrawnFromExpander
                      edgeId={concept.edge_id}
                      count={concept.drawnFromCount || 0}
                      onOpenQuestion={(q) => onOpenInPlace && onOpenInPlace(
                        { conceptId: q.conceptId, path: q.graphPath || [], answerId: q.linkId != null ? q.linkId : null },
                        { conceptId: concept.id, path: concept.graph_path || [] }
                      )}
                    />
                    {canEditTags && communityId && canManageCard(concept) && (
                      <RaisedByPanel
                        edgeId={concept.edge_id}
                        communityId={communityId}
                        items={concept.raisedBy || []}
                        onSaved={onTagsChanged || onAnswersChanged}
                      />
                    )}
                  </div>
                )}
                {/* Phase 73: ungroup control (curated edit mode, questions with children). */}
                {editMode && onUngroup && Number(concept.child_count) > 0 && (
                  <button
                    type="button"
                    style={styles.ungroupBtn}
                    title="Move its sub-questions up to this level and remove this question"
                    onClick={(e) => { e.stopPropagation(); onUngroup(concept); }}
                  >Ungroup</button>
                )}
                {concept.flag_count != null && Number(concept.flag_count) > 0 && Number(concept.flag_count) < 10 && (
                  <div style={styles.flagCount}>
                    {concept.flag_count} {Number(concept.flag_count) === 1 ? 'user has' : 'users have'} flagged this as spam
                  </div>
                )}
                {editMode && onDeleteEdge && confirmingDeleteId === concept.edge_id && (
                  <div style={styles.deleteConfirm} onClick={(e) => e.stopPropagation()}>
                    <div style={styles.deleteConfirmText}>
                      Delete “{concept.name}”
                      {Number(concept.child_count) > 0
                        ? ` and its ${concept.child_count} sub-question${Number(concept.child_count) === 1 ? '' : 's'}?`
                        : '?'}
                    </div>
                    {deleteError && <div style={styles.deleteErr}>{deleteError}</div>}
                    <div style={styles.deleteConfirmBtns}>
                      <button type="button" style={styles.deleteYes} disabled={deletingId === concept.edge_id}
                        onClick={() => handleConfirmDelete(concept.edge_id)}>
                        {deletingId === concept.edge_id ? 'Deleting…' : 'Delete'}
                      </button>
                      <button type="button" style={styles.deleteNo}
                        onClick={() => { setConfirmingDeleteId(null); setDeleteError(null); }}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>

              {showAnswers && !nestMode && (
                <CardAnswerSection
                  answers={concept.answers || []}
                  edgeId={concept.edge_id}
                  canManage={canManageAnswers}
                  editMode={editMode}
                  isGuest={isGuest}
                  onRequestLogin={onRequestLogin}
                  onChanged={onAnswersChanged}
                  tagGroups={tagGroups}
                  canEditTags={canEditTags}
                  onTagsChanged={onTagsChanged}
                  onOpenInPlace={onOpenInPlace}
                  sourceCard={{ conceptId: concept.id, path: concept.graph_path || [] }}
                  isContributor={isContributor}
                  currentUserId={currentUserId}
                />
              )}

              {/* Phase 72f: open-community in-card link section. */}
              {showLinks && !nestMode && concept.edge_id != null && (
                <CardLinksSection
                  mode="card"
                  edgeId={concept.edge_id}
                  conceptId={concept.id}
                  path={path}
                  topLink={concept.topLink || null}
                  linkCount={concept.link_count != null ? Number(concept.link_count) : 0}
                  isGuest={isGuest}
                  user={currentUserId != null ? { id: currentUserId } : null}
                  onRequestLogin={onRequestLogin}
                  allowAddLink={canAddLink}
                  voteSets={voteSets}
                  onChanged={onLinksChanged || onAnswersChanged}
                  onOpenConceptTab={onOpenConceptTab}
                />
              )}

              {/* Phase 72e-1: reader feedback icon (curated, view + edit mode). */}
              {showFeedback && !nestMode && concept.edge_id != null && (
                <div style={styles.feedbackFooter} onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    style={styles.feedbackBtn}
                    onClick={() => setFeedbackEdgeId(concept.edge_id)}
                    title="Reader feedback — suggest a change"
                  >
                    <FeedbackIcon />
                    {Number(concept.openFeedbackCount) > 0 && (
                      <span style={styles.feedbackCount}>{concept.openFeedbackCount}</span>
                    )}
                  </button>
                </div>
              )}

              {showVotes && (
                <div style={styles.voteSection}>
                  <button
                    style={{
                      ...styles.voteButton,
                      ...(concept.user_voted ? styles.voteButtonActive : {}),
                      ...(!onVote ? styles.voteButtonReadOnly : {}),
                    }}
                    onClick={onVote ? (e) => {
                      e.stopPropagation();
                      onVote(concept.edge_id, concept.user_voted, path);
                    } : undefined}
                    title={!onVote ? 'Log in to vote on questions' : undefined}
                  >
                    ▲ {concept.vote_count}
                  </button>
                  {onSwapClick ? (
                    <button
                      style={{
                        ...styles.swapButton,
                        ...(concept.user_swapped ? styles.swapButtonActive : {}),
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSwapClick(concept);
                      }}
                      title="Pick another question you prefer to this one"
                    >
                      ⇄ {concept.swap_count || 0}
                    </button>
                  ) : (Number(concept.swap_count) > 0 && (
                    <span
                      style={styles.swapButton}
                      title="Log in to vote on swaps"
                    >
                      ⇄ {concept.swap_count}
                    </span>
                  ))}
                </div>
              )}

            </div>
          );
        })}
      </div>

      {/* Phase 14a: Right-click context menu */}
      {contextMenu && (
        <div
          style={{
            position: 'fixed',
            top: contextMenu.y,
            left: contextMenu.x,
            backgroundColor: '#faf9f6',
            border: '1px solid #d4d0c8',
            borderRadius: '3px',
            boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
            zIndex: 10001,
            fontFamily: '"EB Garamond", Georgia, serif',
            fontSize: '14px',
            minWidth: '180px',
          }}
          onClick={e => e.stopPropagation()}
        >
          {onCompareChildren && (
            <div
              style={{
                padding: '8px 14px',
                cursor: 'pointer',
                color: '#333',
              }}
              onMouseEnter={e => e.currentTarget.style.backgroundColor = '#f0ece4'}
              onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}
              onClick={() => {
                onCompareChildren(contextMenu.child);
                setContextMenu(null);
              }}
            >
              Compare sub-questions…
            </div>
          )}
          {onNestUnderSibling && (
            <div
              style={{
                padding: '8px 14px',
                cursor: 'pointer',
                color: '#333',
                borderTop: onCompareChildren ? '1px solid #e8e4dc' : 'none',
              }}
              onMouseEnter={e => e.currentTarget.style.backgroundColor = '#f0ece4'}
              onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}
              onClick={() => {
                onNestUnderSibling(contextMenu.child);
                setContextMenu(null);
              }}
            >
              Nest under sibling…
            </div>
          )}
          {onFlag && (
            <div
              style={{
                padding: '8px 14px',
                cursor: 'pointer',
                color: '#555',
                borderTop: (onCompareChildren || onNestUnderSibling) ? '1px solid #e8e4dc' : 'none',
              }}
              onMouseEnter={e => e.currentTarget.style.backgroundColor = '#f0ece4'}
              onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}
              onClick={() => {
                if (contextMenu.child.user_flagged && onUnflag) {
                  onUnflag(contextMenu.child);
                } else {
                  onFlag(contextMenu.child);
                }
                setContextMenu(null);
              }}
            >
              {contextMenu.child.user_flagged ? 'Unflag as spam' : 'Flag as spam'}
            </div>
          )}
        </div>
      )}

      {/* Phase 72e-1: feedback panel for the card whose icon was clicked. The
          concept is re-derived from the live list so its name/answers stay fresh. */}
      {feedbackEdgeId != null && (() => {
        const fbConcept = concepts.find((c) => c.edge_id === feedbackEdgeId);
        if (!fbConcept) return null;
        return (
          <FeedbackPanel
            concept={fbConcept}
            isOwner={canManageAnswers}
            isGuest={isGuest}
            currentUserId={currentUserId}
            onRequestLogin={onRequestLogin}
            onClose={() => setFeedbackEdgeId(null)}
            onChanged={onFeedbackChanged || onAnswersChanged}
            onAccepted={onFeedbackAccepted}
          />
        );
      })()}
    </>
  );
};

const styles = {
  tierHeader: {
    fontSize: '14px',
    color: '#888',
    fontFamily: '"EB Garamond", Georgia, serif',
    fontStyle: 'normal',
    paddingBottom: '8px',
    marginBottom: '4px',
    borderBottom: '1px solid #e0e0e0',
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
    gap: '20px',
    marginBottom: '80px',
  },
  card: {
    backgroundColor: 'white',
    borderRadius: '8px',
    boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
    overflow: 'hidden',
    transition: 'transform 0.2s, box-shadow 0.2s',
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
  },
  cardSelected: {
    boxShadow: '0 0 0 2px #333',
  },
  cardEdit: {
    border: '1px dashed #999',
    cursor: 'default',
  },
  deleteBtn: {
    flexShrink: 0,
    fontSize: '14px',
    lineHeight: 1,
    color: '#999',
    cursor: 'pointer',
    border: 'none',
    background: 'none',
    padding: '2px 4px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  deleteConfirm: {
    marginTop: '10px',
    padding: '10px',
    border: '1px solid #e0d9cf',
    borderRadius: '4px',
    backgroundColor: '#faf6f0',
  },
  deleteConfirmText: {
    fontSize: '13px',
    color: '#333',
    fontFamily: '"EB Garamond", Georgia, serif',
    marginBottom: '8px',
  },
  deleteErr: {
    fontSize: '12px',
    color: '#c44',
    fontFamily: '"EB Garamond", Georgia, serif',
    marginBottom: '8px',
  },
  deleteConfirmBtns: {
    display: 'flex',
    gap: '10px',
  },
  deleteYes: {
    fontSize: '12px',
    color: '#333',
    cursor: 'pointer',
    fontFamily: '"EB Garamond", Georgia, serif',
    border: '1px solid #e0d9cf',
    padding: '3px 12px',
    borderRadius: '3px',
    backgroundColor: '#faf9f6',
  },
  deleteNo: {
    fontSize: '12px',
    color: '#999',
    cursor: 'pointer',
    fontFamily: '"EB Garamond", Georgia, serif',
    border: 'none',
    background: 'none',
    padding: 0,
  },
  cardContent: {
    padding: '20px',
    flex: 1,
  },
  nestCheckboxRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    marginBottom: '10px',
    cursor: 'pointer',
  },
  nestCheckbox: {
    cursor: 'pointer',
    accentColor: '#333',
  },
  restructureCheckboxRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    marginBottom: '8px',
    cursor: 'pointer',
  },
  ungroupBtn: {
    marginTop: '8px',
    fontSize: '13px',
    color: '#555',
    cursor: 'pointer',
    border: '1px solid #e0d9cf',
    background: '#faf9f6',
    borderRadius: '3px',
    padding: '3px 10px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  nestCheckboxLabel: {
    fontSize: '13px',
    color: '#666',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  nameRow: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: '8px',
  },
  conceptName: {
    margin: '0 0 10px 0',
    fontSize: '18px',
    color: '#333',
    wordBreak: 'break-word',
    flex: 1,
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  attributeTag: {
    color: '#888',
    fontWeight: '400',
    fontSize: '15px',
  },
  attributeBadge: {
    display: 'inline-block',
    padding: '2px 8px',
    background: '#f0ede8',
    borderRadius: '4px',
    fontSize: '12px',
    color: '#555',
    marginLeft: '6px',
    verticalAlign: 'middle',
    flexShrink: 0,
  },
  dotsContainer: {
    display: 'flex',
    gap: '4px',
    flexShrink: 0,
    paddingTop: '4px',
  },
  nestedFlagWrap: {
    position: 'relative',
    flexShrink: 0,
  },
  nestedFlag: {
    display: 'inline-block',
    fontSize: '15px',
    lineHeight: '1',
    color: '#999',
    cursor: 'pointer',
    padding: '2px',
  },
  nestedPicker: {
    position: 'absolute',
    top: '100%',
    right: 0,
    marginTop: '4px',
    backgroundColor: '#faf9f6',
    border: '1px solid #d4d0c8',
    borderRadius: '3px',
    boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
    zIndex: 10001,
    minWidth: '160px',
    fontFamily: '"EB Garamond", Georgia, serif',
    fontSize: '14px',
  },
  nestedPickerItem: {
    padding: '8px 14px',
    cursor: 'pointer',
    color: '#333',
    whiteSpace: 'nowrap',
  },
  dot: {
    width: '10px',
    height: '10px',
    borderRadius: '50%',
    display: 'inline-block',
  },
  childCount: {
    fontSize: '14px',
    color: '#888',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  // Phase 85d: the per-card approach line (dot + name), below the question text.
  cardApproaches: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px 12px',
    margin: '4px 0 2px',
  },
  cardApproachItem: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
  },
  cardApproachDot: {
    width: '9px',
    height: '9px',
    borderRadius: '50%',
    flexShrink: 0,
    display: 'inline-block',
  },
  cardApproachName: {
    fontSize: '13px',
    color: '#555',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  addedBy: {
    fontSize: '12px',
    color: '#999',
    fontFamily: '"EB Garamond", Georgia, serif',
    marginTop: '2px',
  },
  tagRow: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '6px',
    marginTop: '6px',
  },
  tagPickerWrap: { position: 'relative' },
  raisedByRow: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: '8px',
    marginTop: '4px',
  },
  tagEditBtn: {
    fontSize: '11px',
    color: '#777',
    fontFamily: '"EB Garamond", Georgia, serif',
    border: '1px solid #cfc9bd',
    borderRadius: '10px',
    padding: '1px 8px',
    backgroundColor: 'white',
    cursor: 'pointer',
  },
  feedbackFooter: {
    display: 'flex',
    justifyContent: 'flex-end',
    padding: '8px 14px',
    borderTop: '1px solid #eee',
    backgroundColor: '#fafafa',
  },
  feedbackBtn: {
    display: 'flex',
    alignItems: 'center',
    gap: '5px',
    fontSize: '13px',
    color: '#777',
    cursor: 'pointer',
    border: '1px solid #e0d9cf',
    background: '#faf9f6',
    borderRadius: '3px',
    padding: '3px 9px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  feedbackCount: {
    fontSize: '12px',
    color: '#555',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  flagCount: {
    fontSize: '12px',
    color: '#c33',
    fontFamily: '"EB Garamond", Georgia, serif',
    marginTop: '4px',
  },
  voteSection: {
    borderTop: '1px solid #eee',
    padding: '12px 20px',
    backgroundColor: '#fafafa',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
  },
  voteButton: {
    padding: '8px 16px',
    backgroundColor: '#f0f0f0',
    border: '1px solid #ddd',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '14px',
    fontWeight: '500',
    color: '#555',
    transition: 'all 0.2s',
  },
  voteButtonActive: {
    backgroundColor: '#333',
    color: '#faf9f6',
    borderColor: '#333',
  },
  voteButtonReadOnly: {
    cursor: 'default',
    opacity: 0.7,
  },
  swapButton: {
    padding: '8px 12px',
    backgroundColor: '#f0f0f0',
    border: '1px solid #ddd',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '14px',
    fontWeight: '500',
    color: '#555',
    transition: 'all 0.2s',
  },
  swapButtonActive: {
    backgroundColor: '#333',
    color: '#faf9f6',
    borderColor: '#333',
  },
};

export default ConceptGrid;
