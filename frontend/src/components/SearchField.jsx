import React, { useState, useEffect, useRef, useCallback } from 'react';
import ReactDOM from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { conceptsAPI } from '../services/api';
import useIsPhone from '../utils/useIsPhone';

const SearchField = ({ parentId, path, viewMode, onConceptAdded, isRootPage, graphTabId, onNavigate, isGuest = false, communityId, canCreate, curated = false, onOpenQuestion }) => {
  // Phase 72a: whether add/create affordances show. Defaults to the pre-72a
  // rule (any logged-in user) when the caller doesn't pass canCreate; curated
  // communities pass false for non-owners.
  // Phase 72c-1: in curated communities the search field never creates — questions
  // are added through edit mode's "+ New question" affordance. Search still works.
  const allowCreate = curated ? false : (canCreate === undefined ? !isGuest : canCreate);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [exactMatch, setExactMatch] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [addingName, setAddingName] = useState(null);
  // Phase 75a: id of the result expanded into its per-placement rows (when a
  // question sits in several visible places in the community).
  const [expandedResultId, setExpandedResultId] = useState(null);

  // Attribute picker state
  const [attributes, setAttributes] = useState([]);
  const [showAttributePicker, setShowAttributePicker] = useState(false);
  const [pendingAction, setPendingAction] = useState(null); // { type: 'child' | 'root', name: string }
  const [exactMatchRootAttributes, setExactMatchRootAttributes] = useState([]);

  // Tooltip state for corpus badges
  const [tooltip, setTooltip] = useState(null); // { text, x, y }

  const isPhone = useIsPhone();
  // Phone: smaller bottom offset, a 16px font (anything smaller makes iOS zoom in
  // on focus), and a shorter dropdown so it never fills the screen.
  const wrapperStyle = isPhone ? { ...styles.wrapper, bottom: '16px' } : styles.wrapper;
  const inputStyle = isPhone ? { ...styles.input, padding: '11px 16px', fontSize: '16px' } : styles.input;
  const dropdownStyle = isPhone ? { ...styles.dropdown, maxHeight: '40vh' } : styles.dropdown;

  const navigate = useNavigate();
  const inputRef = useRef(null);
  const dropdownRef = useRef(null);
  const debounceTimer = useRef(null);

  // Load available attributes on mount
  useEffect(() => {
    conceptsAPI.getAttributes()
      .then(response => {
        setAttributes(response.data.attributes);
      })
      .catch(err => {
        console.error('Failed to load attributes:', err);
      });
  }, []);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (
        dropdownRef.current && !dropdownRef.current.contains(e.target) &&
        inputRef.current && !inputRef.current.contains(e.target)
      ) {
        setShowDropdown(false);
        setShowAttributePicker(false);
        setPendingAction(null);
        setExpandedResultId(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Debounced search
  const doSearch = useCallback(async (searchTerm) => {
    if (!searchTerm || searchTerm.trim().length === 0) {
      setResults([]);
      setExactMatch(false);
      setShowDropdown(false);
      setExpandedResultId(null);
      return;
    }

    try {
      setLoading(true);
      const response = await conceptsAPI.searchConcepts(
        searchTerm,
        parentId || undefined,
        parentId ? (path || '') : undefined,
        undefined,
        communityId
      );
      setResults(response.data.results);
      setExactMatch(response.data.exactMatch);
      setExactMatchRootAttributes(response.data.exactMatchRootAttributes || []);
      setExpandedResultId(null);
      setShowDropdown(true);
    } catch (err) {
      console.error('Search failed:', err);
    } finally {
      setLoading(false);
    }
  }, [parentId, path, communityId]);

  const handleInputChange = (e) => {
    const value = e.target.value;
    setQuery(value);

    // Reset attribute picker when typing
    setShowAttributePicker(false);
    setPendingAction(null);

    // Debounce search by 300ms
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => {
      doSearch(value);
    }, 300);
  };

  // Phase 75a: open the question at a specific visible placement (its real place
  // in the graph). `graphPath` is root-to-parent inclusive; an empty path opens
  // it as a root (the pre-75a behaviour, used when there is no visible placement).
  const openAtPath = (concept, graphPath, childCount, hasPlacement) => {
    const resolvedPath = Array.isArray(graphPath) ? graphPath : [];
    // Phase 83: in a curated community a chosen VISIBLE placement obeys rule 2 — a
    // question with no sub-questions opens its card in place (83c point 2: this holds
    // for a top-level question too, whose placement path is empty). A result with no
    // visible placement keeps the pre-83 behaviour (opens as a root). Open communities
    // are unchanged.
    if (curated && onOpenQuestion && hasPlacement) {
      onOpenQuestion(concept.id, resolvedPath, { subQuestionCount: Number(childCount || 0), label: concept.name });
      setQuery('');
      setShowDropdown(false);
      setShowAttributePicker(false);
      setPendingAction(null);
      setExpandedResultId(null);
      return;
    }
    if (graphTabId && onNavigate) {
      // Tab mode: navigate the current tab to the concept's children view.
      onNavigate(graphTabId, {
        tabType: 'concept',
        conceptId: concept.id,
        path: resolvedPath,
        viewMode: 'children',
        label: concept.name,
      });
    } else {
      // Standalone mode: URL navigation, carrying the placement path.
      const qs = resolvedPath.length ? `?path=${resolvedPath.join(',')}` : '';
      navigate(`/concept/${concept.id}${qs}`);
    }
    setQuery('');
    setShowDropdown(false);
    setShowAttributePicker(false);
    setPendingAction(null);
    setExpandedResultId(null);
  };

  const handleResultClick = (concept) => {
    const placements = concept.placements || [];
    // Phase 75a: several visible placements — expand this result into one row per
    // placement rather than opening it. One or zero placements open immediately
    // (zero keeps the pre-75a path [] behaviour).
    if (placements.length > 1) {
      setExpandedResultId(prev => (prev === concept.id ? null : concept.id));
      return;
    }
    openAtPath(concept, placements[0] ? placements[0].graphPath : [], placements[0] ? placements[0].childCount : 0, !!placements[0]);
  };

  // Step 1a: Add as child — no attribute picker needed; backend derives attribute from graph root
  const handleAddAsChildClick = async (name) => {
    if (!parentId) return;
    try {
      setAddingName(name);
      const pathString = path || '';
      await conceptsAPI.createChildConcept(name, parentId, pathString);
      setQuery('');
      setShowDropdown(false);
      setShowAttributePicker(false);
      setPendingAction(null);
      if (onConceptAdded) onConceptAdded();
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to create question');
    } finally {
      setAddingName(null);
    }
  };

  // Step 1b: Create as root -> show attribute picker, or auto-assign if only one available attribute
  const handleCreateRootClick = (name) => {
    // Filter out attributes that already have root edges for this concept
    const availableAttrs = attributes.filter(a => !exactMatchRootAttributes.includes(a.name));
    if (availableAttrs.length === 1) {
      // Single available attribute: skip picker, auto-assign
      handleAttributeSelect(availableAttrs[0].id, { type: 'root', name });
      return;
    }
    setPendingAction({ type: 'root', name });
    setShowAttributePicker(true);
  };

  // Step 2: user picks an attribute -> create root concept (child creation skips this step)
  const handleAttributeSelect = async (attributeId, actionOverride) => {
    const action = actionOverride || pendingAction;
    if (!action) return;

    const { type, name } = action;
    if (type !== 'root') return;

    try {
      setAddingName(name);
      await conceptsAPI.createRootConcept(name, attributeId, communityId);

      setQuery('');
      setShowDropdown(false);
      setShowAttributePicker(false);
      setPendingAction(null);
      if (onConceptAdded) onConceptAdded();
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to create question');
    } finally {
      setAddingName(null);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      setShowDropdown(false);
      setShowAttributePicker(false);
      setPendingAction(null);
      setExpandedResultId(null);
      inputRef.current?.blur();
    }
  };

  // Phase 75a: a placement's breadcrumb (ancestor names, root first). Shorten the
  // middle with "…" when the path is long so the row stays on one line.
  const formatBreadcrumb = (ancestorNames) => {
    const names = (ancestorNames || []).filter(n => n && n.length > 0);
    if (names.length === 0) return 'Top level';
    if (names.length <= 3) return names.join(' › ');
    return `${names[0]} › … › ${names[names.length - 1]}`;
  };

  const trimmedQuery = query.trim();

  // "Add as child" logic: on a concept page, in children view, and typed text isn't already a child
  // Guests cannot add concepts
  const canAddChild = allowCreate && parentId && viewMode === 'children';
  const queryIsChild = results.some(
    r => r.name.toLowerCase() === trimmedQuery.toLowerCase() && r.isChild
  );
  const showAddChildOption = canAddChild && trimmedQuery.length > 0 && !queryIsChild;

  // "Create as root" logic: on root page. Allow if concept doesn't exist, or if it exists
  // but doesn't have root edges for all enabled attributes (user can add with a different attribute).
  // Hide only if concept already has root edges for every enabled attribute.
  // Guests cannot create concepts
  const exactMatchIsFullyRooted = exactMatch && attributes.length > 0 &&
    attributes.every(a => exactMatchRootAttributes.includes(a.name));
  const showCreateRootOption = allowCreate && isRootPage && trimmedQuery.length > 0 && !exactMatchIsFullyRooted;

  const showAddOption = showAddChildOption || showCreateRootOption;

  return (
    <div style={wrapperStyle} data-orca-searchbar="1">
      {/* Dropdown appears above the input */}
      {showDropdown && (results.length > 0 || showAddOption) && (
        <div ref={dropdownRef} style={dropdownStyle}>
          
          {/* Attribute picker - shown when user has clicked add/create */}
          {showAttributePicker && pendingAction && (
            <div style={styles.attributePickerSection}>
              <div style={styles.attributePickerLabel}>
                Select attribute for "{pendingAction.name}":
              </div>
              <div style={styles.attributeButtons}>
                {attributes.filter(a => !exactMatchRootAttributes.includes(a.name)).map(attr => (
                  <button
                    key={attr.id}
                    style={styles.attributeButton}
                    onClick={() => handleAttributeSelect(attr.id)}
                    disabled={addingName !== null}
                  >
                    {attr.name}
                  </button>
                ))}
              </div>
              {addingName && (
                <div style={styles.addingText}>Creating...</div>
              )}
            </div>
          )}

          {/* Add as child option (only when attribute picker is NOT showing) */}
          {!showAttributePicker && showAddChildOption && (
            addingName === trimmedQuery ? (
              <div style={{ ...styles.addOption, color: '#999', fontStyle: 'normal' }}>
                <span style={styles.addIcon}>...</span>
                <span>Creating...</span>
              </div>
            ) : (
              <div
                style={styles.addOption}
                onClick={() => handleAddAsChildClick(trimmedQuery)}
              >
                <span style={styles.addIcon}>+</span>
                <span>Add "<strong>{trimmedQuery}</strong>" as sub-question</span>
              </div>
            )
          )}

          {/* Create as root concept option (only when attribute picker is NOT showing) */}
          {!showAttributePicker && showCreateRootOption && (
            <div
              style={styles.addOption}
              onClick={() => handleCreateRootClick(trimmedQuery)}
            >
              <span style={styles.addIcon}>+</span>
              <span>{exactMatch ? 'Add' : 'Create'} "<strong>{trimmedQuery}</strong>" as root question</span>
            </div>
          )}

          {/* Divider between add option and search results */}
          {(showAddOption || showAttributePicker) && results.length > 0 && (
            <div style={styles.divider} />
          )}

          {/* Search results */}
          {results.map((result, idx) => {
            // Determine if this result has context (saved tabs)
            const hasContext = (result.savedTabs && result.savedTabs.length > 0);
            const prevResult = idx > 0 ? results[idx - 1] : null;
            const prevHasContext = prevResult && (prevResult.savedTabs && prevResult.savedTabs.length > 0);

            // Show "In your votes" header before first contextual result
            const isFirstContextResult = idx === 0 && hasContext;
            // Show divider between contextual and non-contextual results
            const isFirstNonContextAfterContext = prevHasContext && !hasContext;

            return (
              <React.Fragment key={result.id}>
                {isFirstContextResult && (
                  <div style={styles.savedSectionHeader}>In your votes</div>
                )}
                {isFirstNonContextAfterContext && (
                  <div style={styles.divider} />
                )}
                <div
                  style={{
                    ...styles.resultItem,
                    ...(result.isChild ? styles.resultItemChild : {}),
                  }}
                  onClick={() => handleResultClick(result)}
                >
                  <div style={styles.resultName}>
                    {result.name}
                    {result.matchType === 'similar' && (
                      <span style={styles.similarBadge}>similar</span>
                    )}
                  </div>
                  <div style={styles.resultBadges}>
                    {result.savedTabs && result.savedTabs.length > 0 && (
                      <span style={styles.savedTabBadge}>Voted</span>
                    )}
                    {result.isChild && (
                      <span style={styles.childBadge}>sub-question</span>
                    )}
                    {(result.placementCount || 0) > 1 && (
                      <span style={styles.childBadge}>
                        {result.placementCount} places
                      </span>
                    )}
                  </div>
                </div>

                {/* Phase 75a: expanded per-placement rows (several visible places) */}
                {expandedResultId === result.id && (result.placements || []).length > 1 && (
                  <div style={styles.placementSection}>
                    {result.placements.map((placement) => (
                      <button
                        key={placement.edgeId}
                        type="button"
                        style={styles.placementRow}
                        onClick={() => openAtPath(result, placement.graphPath, placement.childCount, true)}
                      >
                        <span style={styles.placementCrumb}>
                          {formatBreadcrumb(placement.ancestorNames)}
                        </span>
                        <span style={styles.placementCount}>
                          {placement.childCount === 1
                            ? '1 sub-question'
                            : `${placement.childCount} sub-questions`}
                        </span>
                      </button>
                    ))}
                    {result.placementCount > result.placements.length && (
                      <div style={styles.placementMore}>
                        and {result.placementCount - result.placements.length} more
                      </div>
                    )}
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>
      )}

      {/* Loading indicator in dropdown position */}
      {showDropdown && loading && results.length === 0 && (
        <div ref={dropdownRef} style={dropdownStyle}>
          <div style={styles.loadingItem}>Searching...</div>
        </div>
      )}

      {/* Search input */}
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={handleInputChange}
        onFocus={() => { if (results.length > 0 || (showAddOption && trimmedQuery)) setShowDropdown(true); }}
        onKeyDown={handleKeyDown}
        placeholder={allowCreate ? 'Add / Search...' : 'Search...'}
        maxLength={255}
        style={inputStyle}
      />

      {/* Corpus badge tooltip — rendered via portal to avoid affecting dropdown layout */}
      {tooltip && ReactDOM.createPortal(
        <div style={{
          position: 'fixed',
          left: tooltip.x,
          top: tooltip.y,
          transform: 'translate(-50%, -100%)',
          marginTop: -4,
          padding: '4px 8px',
          fontSize: '11px',
          fontFamily: '"EB Garamond", Georgia, serif',
          color: '#333',
          backgroundColor: '#fff',
          border: '1px solid #ccc',
          borderRadius: '4px',
          whiteSpace: 'nowrap',
          maxWidth: '300px',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          zIndex: 10001,
          boxShadow: '0 1px 4px rgba(0,0,0,0.12)',
          pointerEvents: 'none',
        }}>
          {tooltip.text}
        </div>,
        window.document.body
      )}
    </div>
  );
};

const styles = {
  wrapper: {
    position: 'fixed',
    bottom: '30px',
    left: '50%',
    transform: 'translateX(-50%)',
    width: 'min(760px, 92vw)',
    zIndex: 1000,
  },
  input: {
    width: '100%',
    padding: '15px 20px',
    fontSize: '18px',
    fontFamily: '"EB Garamond", Georgia, serif',
    border: '1px solid #ccc',
    borderRadius: '8px',
    backgroundColor: 'white',
    boxShadow: '0 2px 8px rgba(0,0,0,0.1)',
    outline: 'none',
    boxSizing: 'border-box',
    color: '#333',
  },
  dropdown: {
    position: 'absolute',
    bottom: '100%',
    left: 0,
    right: 0,
    marginBottom: '4px',
    backgroundColor: 'white',
    border: '1px solid #ddd',
    borderRadius: '8px',
    boxShadow: '0 -4px 12px rgba(0,0,0,0.1)',
    maxHeight: '460px',
    overflowY: 'auto',
  },
  attributePickerSection: {
    padding: '12px 16px',
    borderBottom: '1px solid #f0f0f0',
  },
  attributePickerLabel: {
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#666',
    marginBottom: '8px',
  },
  attributeButtons: {
    display: 'flex',
    gap: '8px',
  },
  attributeButton: {
    padding: '6px 14px',
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
    backgroundColor: '#faf9f7',
    border: '1px solid #ccc',
    borderRadius: '4px',
    cursor: 'pointer',
    color: '#333',
    transition: 'background-color 0.15s, border-color 0.15s',
  },
  resultItem: {
    padding: '12px 20px',
    cursor: 'pointer',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    fontSize: '16px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#333',
    borderBottom: '1px solid #f0f0f0',
    transition: 'background-color 0.1s',
  },
  resultItemChild: {
    backgroundColor: '#fafafa',
  },
  resultName: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    flexWrap: 'wrap',
    flex: 1,
    minWidth: 0,
    overflowWrap: 'break-word',
    wordBreak: 'break-word',
  },
  resultBadges: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '6px',
    flexShrink: 0,
  },
  similarBadge: {
    fontSize: '11px',
    color: '#999',
    fontStyle: 'normal',
  },
  childBadge: {
    fontSize: '11px',
    color: '#888',
    backgroundColor: '#f0f0f0',
    padding: '2px 6px',
    borderRadius: '3px',
    whiteSpace: 'nowrap',
  },
  savedTabBadge: {
    fontSize: '11px',
    color: '#555',
    backgroundColor: '#e8f0e8',
    padding: '2px 6px',
    borderRadius: '3px',
    whiteSpace: 'nowrap',
    fontStyle: 'normal',
  },
  corpusBadgeColumn: {
    display: 'flex',
    flexDirection: 'column',
    gap: '3px',
    alignItems: 'flex-start',
  },
  corpusBadge: {
    fontSize: '11px',
    color: '#555',
    backgroundColor: '#e8e8f0',
    padding: '2px 6px',
    borderRadius: '3px',
    whiteSpace: 'nowrap',
    fontStyle: 'normal',
  },
  savedSectionHeader: {
    fontSize: '11px',
    color: '#888',
    fontFamily: '"EB Garamond", Georgia, serif',
    fontStyle: 'normal',
    padding: '6px 16px 2px 16px',
    borderBottom: '1px solid #f0f0f0',
  },
  addOption: {
    padding: '12px 20px',
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    fontSize: '16px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#333',
    borderBottom: '1px solid #f0f0f0',
    transition: 'background-color 0.1s',
    overflowWrap: 'break-word',
    wordBreak: 'break-word',
  },
  addIcon: {
    fontSize: '18px',
    fontWeight: 'bold',
    color: '#333',
  },
  addingText: {
    color: '#999',
    fontStyle: 'normal',
    fontSize: '13px',
    marginTop: '6px',
  },
  divider: {
    height: '1px',
    backgroundColor: '#e0e0e0',
    margin: '0',
  },
  loadingItem: {
    padding: '12px 16px',
    fontSize: '14px',
    color: '#999',
    fontStyle: 'normal',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  placementSection: {
    backgroundColor: '#fafafa',
    borderBottom: '1px solid #f0f0f0',
  },
  placementRow: {
    width: '100%',
    boxSizing: 'border-box',
    textAlign: 'left',
    padding: '10px 20px 10px 36px',
    cursor: 'pointer',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '12px',
    fontSize: '15px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#333',
    backgroundColor: 'transparent',
    border: 'none',
    borderBottom: '1px solid #f0f0f0',
    transition: 'background-color 0.1s',
  },
  placementCrumb: {
    flex: 1,
    minWidth: 0,
    overflowWrap: 'break-word',
    wordBreak: 'break-word',
  },
  placementCount: {
    fontSize: '12px',
    color: '#999',
    whiteSpace: 'nowrap',
    flexShrink: 0,
  },
  placementMore: {
    padding: '8px 20px 8px 36px',
    fontSize: '13px',
    color: '#999',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
};

// Add hover effects via injected stylesheet
const addHoverEffect = () => {
  const style = document.createElement('style');
  style.textContent = `
    .search-result-item:hover {
      background-color: #f5f5f5 !important;
    }
    .search-add-option:hover {
      background-color: #f5f5f5 !important;
    }
  `;
  if (!document.querySelector('[data-search-styles]')) {
    style.setAttribute('data-search-styles', 'true');
    document.head.appendChild(style);
  }
};

// Call once on module load
addHoverEffect();

export default SearchField;
