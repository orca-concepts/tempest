import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { votesAPI, combosAPI, tunnelsAPI, communitiesAPI, conceptsAPI } from '../services/api';
import { arrayMove } from '@dnd-kit/sortable';
import Root from '../pages/Root';
import Concept from '../pages/Concept';
import VotesOverlay from '../components/VotesOverlay';
import GraphViewOverlay from '../components/GraphViewOverlay';
import FeedbackInboxOverlay from '../components/FeedbackInboxOverlay';
import LoginModal from '../components/LoginModal';
import DeleteAccountFlow from '../components/DeleteAccountFlow';
import SidebarDndContext, { SortableItem, SortableGroupWrapper, GroupMemberContext } from '../components/SidebarDndContext';
import InfoPage from '../components/InfoPage';
import ComboListView from '../components/ComboListView';
import ComboTabContent from '../components/ComboTabContent';
import LegalPage from '../components/LegalPage';
import ContactPage from '../components/ContactPage';
import QuestionExtractionPage from '../components/QuestionExtractionPage';
import CommunityChanges from '../pages/CommunityChanges';
import CommunityHow from '../pages/CommunityHow';
import CommunityThreads from '../pages/CommunityThreads';
import TermsPage from '../components/TermsPage';
import PrivacyPage from '../components/PrivacyPage';
import CopyrightPolicyPage from '../components/CopyrightPolicyPage';
import AdminLegalRemovalsPanel from '../components/AdminLegalRemovalsPanel';
import CopyrightPage from '../components/CopyrightPage';
import InfringementNoticePage from '../components/InfringementNoticePage';
import CounterNoticePage from '../components/CounterNoticePage';
import OutreachLanding from '../components/OutreachLanding';
import CommunitiesBrowse from '../components/CommunitiesBrowse';
import useIsPhone from '../utils/useIsPhone';

const isOutreachMode = import.meta.env.VITE_OUTREACH_MODE === 'true';

const AppShell = () => {
  const { logout, logoutEverywhere, user, isGuest, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const isPhone = useIsPhone();

  // Phone: a slide-in menu drawer replaces the sidebar and the header's nav /
  // account controls. Focus moves into the drawer on open and back to Menu on close.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menuButtonRef = useRef(null);
  const drawerRef = useRef(null);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  // Phase 65a-fix-2: suppress default tab activation when the URL is a deep-link.
  // Mount-only — intentionally not reactive (loadAllTabs runs once at mount).
  const hasDeepLinkInUrl = useMemo(() => { // eslint-disable-line react-hooks/exhaustive-deps
    return /^\/(concept|link|tunnel)\/\d+$/.test(location.pathname) ||
      /^\/c\/[^/]+$/.test(location.pathname);
  }, []);

  // Tab-mgmt fix: the ?gtab= tab id the page was loaded with (if any), captured
  // mount-only. On reload we re-activate this tab instead of blindly picking the
  // first tab, and it takes precedence over the localStorage community restore.
  const initialGtabParam = useMemo(() => { // eslint-disable-line react-hooks/exhaustive-deps
    return new URLSearchParams(window.location.search).get('gtab') || null;
  }, []);

  // Phase 30g: Info page detection and header nav
  const INFO_SLUGS = ['thoroughly-conscious-ignorance', 'using-orca'];
  const LEGAL_SLUGS = ['legal', 'terms', 'privacy', 'copyright', 'copyright-policy', 'report-infringement', 'counter-notice', 'admin/legal'];
  const infoSlug = INFO_SLUGS.find(s => location.pathname === `/${s}`);
  const isLegalPage = LEGAL_SLUGS.some(s => location.pathname === `/${s}`);
  const isContactPage = location.pathname === '/contact';
  const isQuestionExtractionPage = location.pathname === '/question-extraction';
  // Phase 79a: the weekly "What changed" page, mounted like the static pages. Its
  // two-segment path does not collide with the single-segment /c/:slug deep link.
  const isChangesPage = /^\/c\/[^/]+\/changes(\/\d{4}-\d{2}-\d{2})?$/.test(location.pathname);
  // Phase 87a: the "How this graph is made" page, mounted exactly like the changes
  // page. isFullCommunityPage covers both — the one flag the rest of AppShell uses so
  // a new page behaves everywhere like the changes page (no ?gtab= rewrite, phone menu,
  // active link, back button).
  const isHowPage = /^\/c\/[^/]+\/how$/.test(location.pathname);
  // Phase 88: the "Threads" page, mounted exactly like the how/changes pages.
  const isThreadsPage = /^\/c\/[^/]+\/threads$/.test(location.pathname);
  const isFullCommunityPage = isChangesPage || isHowPage || isThreadsPage;

  // Graph tabs (new Phase 5c — persistent navigation panes)
  const [graphTabs, setGraphTabs] = useState([]);

  // Tab groups (Phase 5d)
  const [tabGroups, setTabGroups] = useState([]);

  // Sidebar Items (Phase 19b — unified ordered list)
  const [sidebarItems, setSidebarItems] = useState([]);

  // DnD state (Phase 19c)
  const [activeDragId, setActiveDragId] = useState(null); // sidebar_item.id being dragged
  const [overGroupItemId, setOverGroupItemId] = useState(null); // sidebar_item.id of group being hovered

  // Phase 28f: Login modal state
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [loginModalTab, setLoginModalTab] = useState('login');
  const [loginModalNotice, setLoginModalNotice] = useState('');
  const [pendingOrcidData, setPendingOrcidData] = useState(null);

  // Phase 35d: Account dropdown menu and delete flow
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showDeleteFlow, setShowDeleteFlow] = useState(false);
  const accountMenuRef = useRef(null);

  const handleRequestLogin = useCallback(() => {
    setLoginModalTab('login');
    setLoginModalNotice('');
    setShowLoginModal(true);
  }, []);

  // Phase 61c: Detect ORCID registration callback and open signup step 2
  useEffect(() => {
    if (location.state?.openSignupStep2) {
      try {
        const stored = sessionStorage.getItem('orca_pending_orcid_registration');
        if (stored) {
          const data = JSON.parse(stored);
          setPendingOrcidData(data);
          setLoginModalTab('signup');
          setLoginModalNotice('');
          setShowLoginModal(true);
        }
      } catch {}
      // Clear the navigation state so refresh doesn't re-trigger
      window.history.replaceState({}, '');
    }
  }, [location.state]);

  // Active tab: { type: 'corpus', id: N } or { type: 'graph', id: N }
  const [activeTab, setActiveTab] = useState(null);

  // Group renaming state
  const [renamingGroupId, setRenamingGroupId] = useState(null);
  const [groupRenameValue, setGroupRenameValue] = useState('');
  const groupRenameInputRef = useRef(null);

  // Right-click context menu state
  const [contextMenu, setContextMenu] = useState(null); // { x, y, tabType, tabId } or { x, y, groupId }

  // Loading
  const [loading, setLoading] = useState(true);

  // Phase 59b: Unified Votes overlay
  const [votesOpen, setVotesOpen] = useState(false);

  // Phase 72d: graph-view overlay. null | { rootConceptId, currentConceptId, currentPath }.
  const [graphView, setGraphView] = useState(null);

  // Phase 72e-2: owner feedback inbox overlay (communityId | null); a refresh key
  // bumped on close so the header's Inbox count re-reads after owner actions; and
  // a pending-feedback signal that opens a card/page panel after inbox navigation.
  const [feedbackInbox, setFeedbackInbox] = useState(null);
  const [inboxRefreshKey, setInboxRefreshKey] = useState(0);
  const [pendingFeedback, setPendingFeedback] = useState(null);

  // Phase 39b: Combo browse overlay state
  const [comboView, setComboView] = useState(null); // null | { view: 'list' }
  const [guestComboId, setGuestComboId] = useState(null); // deep-linked combo for guests

  // Phase 71: Communities (graph partitions). Active community drives the root
  // list, search, and root creation; resolved from localStorage or "general".
  const [communities, setCommunities] = useState([]);
  const [activeCommunityId, setActiveCommunityId] = useState(null);
  const [activeCommunityName, setActiveCommunityName] = useState('');
  const [communitiesOpen, setCommunitiesOpen] = useState(false);

  // Phase 72c-1: curated edit mode. One flag for the active community (every
  // visible tab belongs to it). Owners of curated communities only; defaults to
  // view, not persisted, and reset whenever the active community changes.
  const [editMode, setEditMode] = useState(false);
  useEffect(() => { setEditMode(false); }, [activeCommunityId]);

  // Tab-mgmt fix 1: becomes true only once graphTabs reflect the resolved auth
  // identity (set by loadAllTabs for a user, or the guest branch). The deep-link
  // effect waits on this so it never resolves against the ephemeral guest tab
  // during the guest→authenticated transition (which caused blank /c/:slug and
  // duplicate tabs from deep links).
  const [tabsLoaded, setTabsLoaded] = useState(false);

  // Tab-mgmt fix 3: a rename signal broadcast to all mounted Concept/Root tabs so
  // they refresh the renamed concept (title, children, breadcrumb, bridges).
  const [renamedConcept, setRenamedConcept] = useState(null); // { conceptId, newName, nonce }

  // Restore the community this browser last chose, from a known community list.
  // Used by the mount effect and as the fallback when a deep link fails to resolve.
  const applyStoredCommunity = useCallback((list) => {
    const storedSlug = localStorage.getItem('orca_active_community');
    const pick = storedSlug ? list.find((c) => c.slug === storedSlug) : undefined;
    if (pick) {
      setActiveCommunityId(pick.id);
      setActiveCommunityName(pick.name);
    }
  }, []);

  useEffect(() => {
    communitiesAPI.listCommunities()
      .then((r) => {
        const list = r.data.communities || [];
        setCommunities(list);
        // Only restore a community this browser explicitly chose before. With no
        // stored choice we leave none active, so Root shows the "select a
        // community" nudge — new users pick one consciously instead of landing
        // in an arbitrary community. (A stale slug for a missing community also
        // falls through to the nudge.)
        // Tab-mgmt fix 2: when the page was loaded with ?gtab=, that tab's
        // community wins (reconciled in loadAllTabs / the sync effect below), so
        // skip the localStorage community restore to avoid a header/content clash.
        // Phase 72e-1 fix 2: a deep link (concept / link / /c:slug) likewise decides
        // the community — skip the stored restore so it can't clobber the target
        // community the deep-link branch adopts below.
        if (initialGtabParam || hasDeepLinkInUrl) return;
        applyStoredCommunity(list);
      })
      .catch(() => setCommunities([]));
  }, []);

  // Tab-mgmt fix 2: keep the active community's name + persisted slug in sync with
  // its id. Covers the ?gtab reload path (loadAllTabs sets only the id there) and
  // is a no-op in every other flow (name/slug already match).
  useEffect(() => {
    if (activeCommunityId == null) return;
    const c = communities.find((x) => x.id === activeCommunityId);
    if (!c) return;
    if (c.name !== activeCommunityName) setActiveCommunityName(c.name);
    if (localStorage.getItem('orca_active_community') !== c.slug) {
      localStorage.setItem('orca_active_community', c.slug);
    }
  }, [communities, activeCommunityId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tab-mgmt fix 2 (defensive, one-shot): after the initial load, never leave a
  // tab from a different community than the active one showing. Runs once, after
  // both tabs and the community list have resolved, so it does not interfere with
  // later cross-community navigation (e.g. "also asked in" bridges).
  const initialReconcileDoneRef = useRef(false);
  useEffect(() => {
    // Phase 79a: on the /c/:slug/changes page, do not rewrite the address with a
    // ?gtab tab URL — keep its path and #hash. Return WITHOUT marking the reconcile
    // done, and depend on isChangesPage, so it still runs when the user moves to a
    // graph view (leaving the changes page).
    if (isFullCommunityPage) return;
    if (initialReconcileDoneRef.current) return;
    if (loading || !tabsLoaded || communities.length === 0) return;
    // Phase 72e-1 fix 2: on a deep-link load the deep link decides both the active
    // tab and the active community — never reconcile toward the stored community,
    // or we'd switch away from the deep-linked (possibly cross-community) tab.
    if (hasDeepLinkInUrl) { initialReconcileDoneRef.current = true; return; }
    if (!activeTab || activeTab.type !== 'graph') return;
    initialReconcileDoneRef.current = true;
    if (activeCommunityId == null) return;
    const tab = graphTabs.find((t) => t.id === activeTab.id);
    if (!tab) return;
    // Root / community-agnostic tabs belong to any community.
    if (tab.tab_type === 'root' || tab.concept_id == null || tab.community_id == null) return;
    if (tab.community_id === activeCommunityId) return;
    const candidate = graphTabs.find(
      (t) => t.tab_type === 'root' || t.concept_id == null || t.community_id === activeCommunityId
    );
    if (candidate) {
      setActiveTab({ type: 'graph', id: candidate.id });
      // Keep the URL + history state in sync with the tab now displayed, the same
      // way in-tab navigation does — but replace (not push), so no spurious back
      // entry and a later reload reads the correct ?gtab (the seed-history effect
      // below bails on reload because history.state.orcaNav is already set).
      const state = {
        orcaNav: true,
        tabId: candidate.id,
        tabType: candidate.tab_type,
        conceptId: candidate.concept_id,
        path: candidate.path || [],
        viewMode: candidate.view_mode || 'children',
      };
      const url = buildGraphTabUrl(candidate.id, candidate.tab_type, candidate.concept_id, candidate.path, candidate.view_mode);
      window.history.replaceState(state, '', url);
    }
  }, [loading, tabsLoaded, communities, activeTab, graphTabs, activeCommunityId, isFullCommunityPage]);

  // Tab-mgmt fix (?gtab root tab): a root tab carries no community (community_id
  // null), so when the page is reloaded with ?gtab=<root tab id>, loadAllTabs
  // can't set the active community and the mount restore effect skipped it (because
  // ?gtab was present). Result: "No community selected" despite a valid stored
  // slug. Order-independent recovery: once tabs + the community list have resolved,
  // if nothing has set the active community, restore the browser's stored choice.
  // Deep links (/concept, /link, /c/:slug) decide the community themselves, so skip
  // them; and a non-root ?gtab tab already set activeCommunityId in loadAllTabs, so
  // this is a no-op there (guard on activeCommunityId == null).
  useEffect(() => {
    if (!tabsLoaded || communities.length === 0) return;
    if (hasDeepLinkInUrl) return;
    if (activeCommunityId != null) return;
    applyStoredCommunity(communities);
  }, [communities, tabsLoaded, activeCommunityId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Phase 72a: re-fetch the community list (e.g. after owner add/remove, which
  // can change `is_owner` for the current user).
  const refreshCommunities = useCallback(async () => {
    try {
      const r = await communitiesAPI.listCommunities();
      setCommunities(r.data.communities || []);
    } catch { /* non-critical */ }
  }, []);

  const handleSelectCommunity = useCallback(async (community) => {
    setActiveCommunityId(community.id);
    setActiveCommunityName(community.name);
    localStorage.setItem('orca_active_community', community.slug);
    setCommunitiesOpen(false);
    // Show the community's roots: reuse an existing root tab, or create one so
    // the user never lands on a tab hidden by the community filter.
    const rootTab = graphTabs.find((t) => t.tab_type === 'root' && !t.concept_id);
    if (rootTab) {
      setActiveTab({ type: 'graph', id: rootTab.id });
    } else if (!isGuest) {
      try {
        const res = await votesAPI.createGraphTab('root', null, [], 'children', 'Root');
        const newTab = res.data.graphTab;
        setGraphTabs((prev) => [...prev, newTab]);
        setActiveTab({ type: 'graph', id: newTab.id });
        await refreshSidebarItems();
      } catch (e) {
        console.error('Failed to create root tab on community switch:', e);
      }
    }
  }, [graphTabs, isGuest]);

  const handleCommunityCreated = useCallback((community) => {
    setCommunities((prev) => [...prev, community].sort((a, b) => a.name.localeCompare(b.name)));
    handleSelectCommunity(community);
  }, [handleSelectCommunity]);

  // Phase 75c: after copying, re-fetch the list from the server (so the copy's
  // copied_from_* attribution fields are present) and switch to it, opening its root.
  const handleCommunityCopied = useCallback(async (community) => {
    await refreshCommunities();
    handleSelectCommunity(community);
  }, [refreshCommunities, handleSelectCommunity]);

  // Tab-mgmt fix 3: a question was renamed (curated edit mode). Concept identity is
  // community-scoped, so the rename applies everywhere the concept appears. (a)
  // Update + persist the label of every open graph tab pointing at that concept,
  // so sidebar/tab titles update without a reload. (b) Broadcast a signal that
  // every mounted Concept/Root tab watches to re-fetch if it shows that concept.
  const handleConceptRenamed = useCallback((conceptId, newName) => {
    const cid = Number(conceptId);
    setGraphTabs((prev) => prev.map((t) => {
      if (Number(t.concept_id) === cid && t.label !== newName) {
        if (!isGuest && typeof t.id === 'number') {
          votesAPI.updateGraphTab(t.id, { label: newName }).catch(() => {});
        }
        return { ...t, label: newName };
      }
      return t;
    }));
    setRenamedConcept({ conceptId: cid, newName, nonce: Date.now() });
  }, [isGuest]);

  // Phase 86a: an owner accepted a feedback suggestion. A rewording fires the same
  // signal as a rename by hand (tab labels + a reload of mounted tabs showing that
  // question). An answer change has no rename, so broadcast a reload for the affected
  // concept (newName null leaves labels untouched; Concept/Root reload on a concept
  // match). Either way, leaving the inbox then shows the changed page.
  const handleFeedbackAccepted = useCallback((info) => {
    if (info && info.renamed && info.renamed.conceptId != null && info.renamed.name != null) {
      handleConceptRenamed(info.renamed.conceptId, info.renamed.name);
    } else if (info && info.conceptId != null) {
      // Phase 86b: a new answer or a branch added under a page — reload the page that
      // shows that question (newName null leaves tab labels alone).
      setRenamedConcept({ conceptId: Number(info.conceptId), newName: null, nonce: Date.now() });
    } else if (info && info.rootList) {
      // Phase 86b: a branch added to the community root list — reload the root grid.
      setRenamedConcept({ conceptId: -1, newName: null, reloadRoots: true, nonce: Date.now() });
    }
  }, [handleConceptRenamed]);

  // Phase 39b: Combo subscriptions (persistent combo tabs)
  const [comboSubscriptions, setComboSubscriptions] = useState([]);

  // Phase 39d: User's owned combos (for "Add to Combo" button in Concept)
  const [ownedCombos, setOwnedCombos] = useState([]);

  // Phase 39e: Refresh key to signal ComboTabContent to reload after edge added from graph
  const [comboRefreshKey, setComboRefreshKey] = useState(0);

  // Phase 58d: Pending scroll-to-link after cross-concept navigation
  const [pendingScrollLinkId, setPendingScrollLinkId] = useState(null);

  // Phase 65a: Pending scroll-to-tunnel-link
  const [pendingScrollTunnelLinkId, setPendingScrollTunnelLinkId] = useState(null);

  // Phase 65a: Toast for unavailable link/tunnel share URLs
  const [unavailableLinkToast, setUnavailableLinkToast] = useState(false);
  useEffect(() => {
    if (!unavailableLinkToast) return;
    const timer = setTimeout(() => setUnavailableLinkToast(false), 4000);
    return () => clearTimeout(timer);
  }, [unavailableLinkToast]);

  // Phase 12b: Sidebar collapse state
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Guest tab ID counter (ephemeral, local-only tabs for non-logged-in users)
  const guestTabCounter = useRef(1);

  // Phase 30c: Browser history integration for graph tab navigation
  const popstateInProgressRef = useRef(false);
  const activeTabRef = useRef(activeTab);
  useEffect(() => { activeTabRef.current = activeTab; }, [activeTab]);
  const graphTabsRef = useRef(graphTabs);
  useEffect(() => { graphTabsRef.current = graphTabs; }, [graphTabs]);
  // Fresh community list for the deep-link effect's async callbacks (its deps do
  // not include `communities`, so the closure's copy can be stale).
  const communitiesRef = useRef(communities);
  useEffect(() => { communitiesRef.current = communities; }, [communities]);
  // The /concept/:id deep-link branch now awaits a placement lookup before opening
  // a tab. Guard against the effect re-entering for the same URL mid-wait and
  // opening two tabs for one link; cleared once the lookup resolves (and the URL
  // has been replaced with '/').
  const conceptDeepLinkInFlightRef = useRef(null);

  // Phase 83: a card to scroll to and highlight once its page is loaded (same
  // one-shot, active-tab-only pattern as pendingFeedback). { conceptId, path,
  // answerId, smooth }. navCardRef carries the card into the next pushed history
  // entry (handleGraphTabNavigate reads it), so Back/Forward re-show the card.
  const [pendingShowCard, setPendingShowCard] = useState(null);
  const navCardRef = useRef(null);
  const arraysEqual = (a, b) => {
    const x = a || [], y = b || [];
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
  };

  // Load all tabs + groups on mount (skip for guests)
  useEffect(() => {
    document.title = 'orca';
    // Tab-mgmt fix 1: wait for auth to settle before choosing the guest vs. user
    // path. `isGuest` is true during the auth check (user is null), so running the
    // guest branch then would set loading=false and populate an ephemeral guest
    // tab prematurely — the deep-link effect could then resolve against it.
    if (authLoading) return;
    if (isGuest) {
      // Guest mode: create one ephemeral local-only graph tab
      const guestTab = {
        id: 'guest-1',
        tab_type: 'root',
        concept_id: null,
        path: [],
        view_mode: 'children',
        label: 'Root',
        group_id: null,
      };
      setGraphTabs([guestTab]);
      setActiveTab({ type: 'graph', id: 'guest-1' });
      setTabsLoaded(true);
      setLoading(false);
    } else {
      loadAllTabs();
    }
  }, [isGuest, authLoading]);

  // Deep link: /concept/:id and /situation/:id
  useEffect(() => {
    // Tab-mgmt fix 1: `tabsLoaded` ensures graphTabs/graphTabsRef reflect the
    // resolved identity before a deep link resolves (so reuse matches and the
    // activated tab still exists).
    if (loading || authLoading || !tabsLoaded) return;

    // /concept/:id?path=1,2,3
    const conceptMatch = location.pathname.match(/^\/concept\/(\d+)$/);
    if (conceptMatch) {
      const conceptId = parseInt(conceptMatch[1]);
      const params = new URLSearchParams(location.search);
      const pathStr = params.get('path');
      const linkPath = pathStr ? pathStr.split(',').map(Number).filter(Boolean) : [];
      // Guard: don't start a second lookup for the same link while the first is in
      // flight (the URL is still /concept/:id until the lookup resolves below).
      const flightKey = location.pathname + location.search;
      if (conceptDeepLinkInFlightRef.current === flightKey) return;
      conceptDeepLinkInFlightRef.current = flightKey;
      // Placement fix (Dec 2026): the link's path may no longer exist (an import or
      // Edit-mode move changed it). Ask the server where this question actually
      // sits now and open THAT path, so an old link still shows the answers and
      // sub-questions. On any failure, fall back to the link's own path, exactly as
      // before. Phase 72e-1 fix 2: the resolved tab also decides the active
      // community (possibly cross-community).
      //
      // navigate('/') MUST run BEFORE handleOpenConceptTab, not after. For a
      // logged-in user with no existing tab, handleOpenConceptTab awaits
      // refreshSidebarItems after activating the new tab; that lets the "Seed
      // initial history entry" effect write ?gtab=<id> into the URL. If navigate
      // ran afterwards it would wipe that ?gtab, and a reload would reopen the first
      // tab instead of this question. Clearing /concept/:id up front also matches
      // the pre-placement-fix order.
      // Phase 80c: a deep link to a question that no longer exists must not leave a
      // blank page with no tab selected. Fall back to a working tab (the first open
      // one, or Root), restore the stored community, and show a notice — the same kind
      // of toast an unknown /c/:slug shows. Works for guests too.
      const fallBack = (message) => {
        applyStoredCommunity(communitiesRef.current);
        const tabs = graphTabsRef.current || [];
        if (tabs.length > 0) {
          setActiveTab({ type: 'graph', id: tabs[0].id });
          if (tabs[0].community_id != null) setActiveCommunityId(tabs[0].community_id);
        } else {
          createDefaultGraphTab();
        }
        setUnavailableLinkToast(message);
        navigate('/', { replace: true });
      };
      const open = async (openPath) => {
        navigate('/', { replace: true });
        const tab = await handleOpenConceptTab(conceptId, openPath);
        if (!tab) { fallBack('This question could not be opened.'); return; }
        if (tab.community_id != null) setActiveCommunityId(tab.community_id);
      };
      // Phase 83: in a curated community a resolvable question with NO sub-questions
      // opens its card in place (its card already shows its papers). A question with
      // sub-questions, an open community, or a removed/unresolved link keep today's
      // behaviour (its own page).
      const openInPlaceAddr = async (openPath) => {
        navigate('/', { replace: true });
        // showCardInPlace adopts the community (a top-level question included) and
        // sets the pending card; fall back if it cannot be opened.
        const tab = await showCardInPlace({ conceptId, path: openPath, answerId: null }, { fromAddress: true });
        if (!tab) { fallBack('This question could not be opened.'); return; }
      };
      conceptsAPI.getConceptPlacement(conceptId, pathStr || undefined)
        .then(({ data }) => {
          const resolved = Array.isArray(data?.path) ? data.path.map(Number) : linkPath;
          const curated = data?.communityMode === 'curated';
          const placed = data?.status === 'exact' || data?.status === 'moved';
          if (curated && placed && (data.subQuestionCount || 0) === 0) openInPlaceAddr(resolved);
          else open(resolved);
        })
        .catch((err) => {
          // 404 → the question is gone (unknown or legally removed). Any other error is
          // a transient placement failure, so still try the link's own path.
          if (err.response && err.response.status === 404) fallBack('This question no longer exists.');
          else open(linkPath);
        })
        .finally(() => { conceptDeepLinkInFlightRef.current = null; });
      return;
    }

    // Phase 72a: /c/:slug — community share link. Resolve the slug, select the
    // community (same path as choosing it in the Communities browser), open its
    // root page, then replace the URL with '/'. Works for guests. Unknown slug
    // falls through to the existing "unavailable link" toast.
    const communityMatch = location.pathname.match(/^\/c\/([^/]+)$/);
    if (communityMatch) {
      const slug = decodeURIComponent(communityMatch[1]);
      communitiesAPI.getCommunityBySlug(slug)
        .then(({ data }) => {
          handleSelectCommunity(data.community);
          navigate('/', { replace: true });
        })
        .catch(() => {
          // Deep link failed — fall back to the stored community (we skipped the
          // mount restore for deep links) so the user isn't left with none.
          applyStoredCommunity(communitiesRef.current);
          setUnavailableLinkToast(true);
          navigate('/', { replace: true });
        });
      return;
    }

    // /situation/:id — situations retired from the UI; redirect to home.
    const comboMatch = location.pathname.match(/^\/situation\/(\d+)$/);
    if (comboMatch) {
      navigate('/', { replace: true });
      return;
    }

    // Phase 65a: /link/:id — resolve to concept page with fragment
    const linkMatch = location.pathname.match(/^\/link\/(\d+)$/);
    if (linkMatch) {
      const linkId = parseInt(linkMatch[1], 10);
      const linkFallBack = (message) => {
        applyStoredCommunity(communitiesRef.current);
        const tabs = graphTabsRef.current || [];
        if (tabs.length > 0) {
          setActiveTab({ type: 'graph', id: tabs[0].id });
          if (tabs[0].community_id != null) setActiveCommunityId(tabs[0].community_id);
        } else {
          createDefaultGraphTab();
        }
        setUnavailableLinkToast(message);
        navigate('/', { replace: true });
      };
      votesAPI.getWebLinkLocation(linkId)
        .then(async ({ data }) => {
          const openPath = (data.parentPath || []).map(Number);
          if (data.communityMode === 'curated') {
            // Phase 83: a /link in a curated community opens the answer's question
            // CARD in place (on its parent's page), scrolled to that answer. Top-level
            // answers adopt the community via showCardInPlace (83c point 2).
            navigate('/', { replace: true });
            const tab = await showCardInPlace(
              { conceptId: Number(data.conceptId), path: openPath, answerId: linkId },
              { fromAddress: true }
            );
            if (!tab) { linkFallBack('This question could not be opened.'); return; }
            return;
          }
          // Open community (unchanged): open the link's OWN question page and let the
          // own-page links section expand and highlight the link (pendingScrollLinkId).
          setPendingScrollLinkId(linkId);
          const tab = await handleOpenConceptTab(Number(data.conceptId), openPath);
          if (!tab) { linkFallBack('This question could not be opened.'); return; }
          if (tab.community_id != null) setActiveCommunityId(tab.community_id);
          navigate('/', { replace: true });
        })
        .catch((err) => {
          // Phase 80c: a /link to a question that no longer exists keeps a working page
          // and shows a notice, like the /concept branch above.
          if (err && err.response && err.response.status === 404) linkFallBack('This question no longer exists.');
          else linkFallBack('This question could not be opened.');
        });
      return;
    }

    // Phase 65a: /tunnel/:id — resolve to concept page with tunnel view
    const tunnelMatch = location.pathname.match(/^\/tunnel\/(\d+)$/);
    if (tunnelMatch) {
      const tunnelLinkId = parseInt(tunnelMatch[1], 10);
      tunnelsAPI.getTunnelLocation(tunnelLinkId)
        .then(async ({ data }) => {
          setPendingScrollTunnelLinkId(tunnelLinkId);
          const tab = await handleOpenConceptTab(data.conceptId, data.parentPath, undefined, undefined, undefined, 'tunnel');
          if (tab && tab.community_id != null) setActiveCommunityId(tab.community_id);
          navigate('/', { replace: true });
        })
        .catch(() => {
          applyStoredCommunity(communitiesRef.current);
          setUnavailableLinkToast(true);
          navigate('/', { replace: true });
        });
      return;
    }
  }, [loading, authLoading, tabsLoaded, location.pathname]);

  // Phase 30c: Build URL for graph tab history entries
  const buildGraphTabUrl = (tabId, tabType, conceptId, path, viewMode) => {
    const params = new URLSearchParams();
    params.set('gtab', String(tabId));
    if (tabType === 'concept' && conceptId) {
      params.set('c', String(conceptId));
      if (path && path.length > 0) {
        params.set('p', path.join(','));
      }
    }
    return '?' + params.toString();
  };

  // Phase 30c: Popstate listener for browser back/forward within graph tabs
  useEffect(() => {
    const handlePopstate = (event) => {
      const state = event.state;
      if (!state || !state.orcaNav) return;

      popstateInProgressRef.current = true;

      // Switch to the correct tab if needed
      const cur = activeTabRef.current;
      if (!cur || cur.type !== 'graph' || cur.id !== state.tabId) {
        setActiveTab({ type: 'graph', id: state.tabId });
      }

      // Update the graph tab's state
      const updates = {
        tab_type: state.tabType,
        concept_id: state.conceptId,
        path: state.path || [],
        view_mode: state.viewMode || 'children',
      };
      setGraphTabs(prev => prev.map(t =>
        t.id === state.tabId ? { ...t, ...updates } : t
      ));

      // Persist to DB (non-blocking)
      if (!isGuest) {
        votesAPI.updateGraphTab(state.tabId, {
          tabType: state.tabType,
          conceptId: state.conceptId,
          path: state.path || [],
          viewMode: state.viewMode || 'children',
        }).catch(err => console.error('Failed to persist popstate nav:', err));
      }

      document.title = 'orca';
      // Phase 83: an entry carrying a card re-shows it (the active tab was restored
      // above, so the right page loads and then the component scrolls to the card).
      if (state.card) setPendingShowCard({ ...state.card, smooth: false });
      popstateInProgressRef.current = false;
    };

    window.addEventListener('popstate', handlePopstate);
    return () => window.removeEventListener('popstate', handlePopstate);
  }, [isGuest]);

  // Phase 30c: Seed initial history entry once tabs are loaded
  useEffect(() => {
    // Phase 79a: don't seed a ?gtab tab URL while the /c/:slug/changes page is shown —
    // it would clobber the page's path and #hash. Depend on isChangesPage so it still
    // seeds when the user moves to a graph view.
    if (isFullCommunityPage) return;
    if (loading || !activeTab || activeTab.type !== 'graph') return;
    // Only seed if history state is not already ours (first load)
    if (window.history.state && window.history.state.orcaNav) return;
    const tab = graphTabs.find(t => t.id === activeTab.id);
    if (!tab) return;
    const state = {
      orcaNav: true,
      tabId: tab.id,
      tabType: tab.tab_type,
      conceptId: tab.concept_id,
      path: tab.path || [],
      viewMode: tab.view_mode || 'children',
    };
    const url = buildGraphTabUrl(tab.id, tab.tab_type, tab.concept_id, tab.path, tab.view_mode);
    window.history.replaceState(state, '', url);
  }, [loading, activeTab, graphTabs, isFullCommunityPage]);

  useEffect(() => {
    if (renamingGroupId && groupRenameInputRef.current) {
      groupRenameInputRef.current.focus();
      groupRenameInputRef.current.select();
    }
  }, [renamingGroupId]);

  // Close context menu on click elsewhere
  useEffect(() => {
    const handleClick = () => setContextMenu(null);
    if (contextMenu) {
      window.document.addEventListener('click', handleClick);
      return () => window.document.removeEventListener('click', handleClick);
    }
  }, [contextMenu]);

  // Close account menu on click outside
  useEffect(() => {
    if (!showAccountMenu) return;
    const handleClick = (e) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target)) {
        setShowAccountMenu(false);
      }
    };
    window.document.addEventListener('mousedown', handleClick);
    return () => window.document.removeEventListener('mousedown', handleClick);
  }, [showAccountMenu]);

  // Phone menu drawer: close when the viewport grows past phone width, and on any
  // route change (choosing a page link navigates). Escape closes it. Focus moves
  // into the drawer on open and returns to the Menu button on close.
  useEffect(() => { if (!isPhone) setDrawerOpen(false); }, [isPhone]);
  useEffect(() => { setDrawerOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!drawerOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') closeDrawer(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen, closeDrawer]);
  const drawerWasOpenRef = useRef(false);
  useEffect(() => {
    if (drawerOpen) {
      drawerWasOpenRef.current = true;
      drawerRef.current?.focus();
    } else if (drawerWasOpenRef.current) {
      drawerWasOpenRef.current = false;
      if (isPhone) menuButtonRef.current?.focus();
    }
  }, [drawerOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadAllTabs = async () => {
    try {
      setLoading(true);
      const [graphRes, groupsRes, sidebarRes] = await Promise.all([
        votesAPI.getGraphTabs().catch(() => ({ data: { graphTabs: [] } })),
        votesAPI.getTabGroups().catch(() => ({ data: { tabGroups: [] } })),
        votesAPI.getSidebarItems().catch(err => {
          console.warn('getSidebarItems failed, sidebar order will be default:', err);
          return { data: { items: [] } };
        }),
      ]);
      const loadedGraph = graphRes.data.graphTabs;
      const loadedGroups = groupsRes.data.tabGroups;
      setGraphTabs(loadedGraph);
      setTabGroups(loadedGroups);
      // Situations retired from the UI: never populate combo state (backend left intact).
      setComboSubscriptions([]);
      setOwnedCombos([]);
      setSidebarItems(sidebarRes.data.items || []);

      // Set active tab: prefer first graph tab, then first corpus tab.
      // Skip when a deep-link is present — the deep-link useEffect will
      // activate the correct tab once its (possibly async) resolution completes.
      if (loadedGraph.length > 0 && !hasDeepLinkInUrl) {
        // Tab-mgmt fix 2: honor ?gtab= on reload — re-activate that exact tab
        // instead of blindly picking the first one, and adopt its community so
        // the header, sidebar, and content agree. (The community name/slug are
        // filled in by the sync effect once the community list has loaded.)
        const gtabTab = initialGtabParam
          ? loadedGraph.find((t) => String(t.id) === String(initialGtabParam))
          : null;
        if (gtabTab) {
          setActiveTab({ type: 'graph', id: gtabTab.id });
          if (gtabTab.community_id != null) {
            setActiveCommunityId(gtabTab.community_id);
          }
        } else {
          setActiveTab({ type: 'graph', id: loadedGraph[0].id });
        }
      } else if (loadedGraph.length === 0) {
        // No tabs at all — will auto-create a default graph tab
        createDefaultGraphTab();
      }
    } catch (err) {
      console.error('Failed to load tabs:', err);
    } finally {
      setTabsLoaded(true);
      setLoading(false);
    }
  };

  const refreshSidebarItems = async () => {
    try {
      const res = await votesAPI.getSidebarItems();
      setSidebarItems(res.data.items || []);
    } catch (err) {
      // non-critical
    }
  };

  // Phase 73: after a restructure, a graph_tab's stored path may have been
  // rewritten server-side. Re-pull the tabs so open tabs don't go blank. Keeps
  // labels/ordering from the server. Guests have ephemeral tabs (no server state),
  // and restructuring is owner-only, so this only runs for logged-in owners.
  const reloadGraphTabs = useCallback(async () => {
    if (isGuest) return;
    try {
      const res = await votesAPI.getGraphTabs();
      setGraphTabs(res.data.graphTabs || []);
    } catch (err) {
      // non-critical
    }
  }, [isGuest]);

  // ─── Sidebar DnD Handlers (Phase 19c) ──────────────────

  const handleDragStart = ({ active }) => {
    setActiveDragId(active.id);
  };

  const handleDragOver = ({ active, over }) => {
    if (!over) { setOverGroupItemId(null); return; }
    const activeItem = sidebarItems.find(i => i.id === active.id);
    const overItem = sidebarItems.find(i => i.id === over.id);
    // Highlight a group when dragging a graph_tab or combo over it
    if ((activeItem?.item_type === 'graph_tab' || activeItem?.item_type === 'combo') && overItem?.item_type === 'group') {
      setOverGroupItemId(over.id);
    } else {
      setOverGroupItemId(null);
    }
  };

  const handleDragEnd = async ({ active, over }) => {
    setActiveDragId(null);
    setOverGroupItemId(null);
    if (!over || active.id === over.id) return;

    const activeItem = sidebarItems.find(i => i.id === active.id);
    const overItem = sidebarItems.find(i => i.id === over.id);
    if (!activeItem || !overItem) return;

    const activeGraphTab = activeItem.item_type === 'graph_tab'
      ? graphTabs.find(t => t.id === activeItem.item_id) : null;
    const activeComboTab = activeItem.item_type === 'combo'
      ? comboSubscriptions.find(c => c.id === activeItem.item_id) : null;
    const activeIsGrouped = !!(activeGraphTab?.group_id || activeComboTab?.group_id);
    const activeDragType = activeItem.item_type === 'graph_tab' ? 'graph'
      : activeItem.item_type === 'combo' ? 'combo' : null;

    // Case 1: Drop a graph_tab or combo onto a group → move to that group
    if ((activeItem.item_type === 'graph_tab' || activeItem.item_type === 'combo') && overItem.item_type === 'group') {
      const tabId = activeItem.item_id;
      const newGroupId = overItem.item_id;
      const oldGroupId = (activeGraphTab || activeComboTab)?.group_id || null;
      if (oldGroupId === newGroupId) return;
      if (activeDragType === 'graph') {
        setGraphTabs(prev => prev.map(t => t.id === tabId ? { ...t, group_id: newGroupId } : t));
      } else {
        setComboSubscriptions(prev => prev.map(c => c.id === tabId ? { ...c, group_id: newGroupId } : c));
      }
      try {
        if (oldGroupId) await votesAPI.removeTabFromGroup(activeDragType, tabId);
        await votesAPI.addTabToGroup(activeDragType, tabId, newGroupId);
        await refreshSidebarItems();
      } catch (err) {
        if (activeDragType === 'graph') {
          setGraphTabs(prev => prev.map(t => t.id === tabId ? { ...t, group_id: oldGroupId } : t));
        } else {
          setComboSubscriptions(prev => prev.map(c => c.id === tabId ? { ...c, group_id: oldGroupId } : c));
        }
        console.error('Failed to move tab into group:', err);
      }
      return;
    }

    // Case 2: Grouped tab dropped on a non-group top-level item → pull out of group
    if (activeIsGrouped && overItem.item_type !== 'group') {
      const tabId = activeItem.item_id;
      const oldGroupId = (activeGraphTab || activeComboTab)?.group_id;
      if (activeDragType === 'graph') {
        setGraphTabs(prev => prev.map(t => t.id === tabId ? { ...t, group_id: null } : t));
      } else if (activeDragType === 'combo') {
        setComboSubscriptions(prev => prev.map(c => c.id === tabId ? { ...c, group_id: null } : c));
      }
      try {
        await votesAPI.removeTabFromGroup(activeDragType, tabId);
        await refreshSidebarItems();
      } catch (err) {
        if (activeDragType === 'graph') {
          setGraphTabs(prev => prev.map(t => t.id === tabId ? { ...t, group_id: oldGroupId } : t));
        } else if (activeDragType === 'combo') {
          setComboSubscriptions(prev => prev.map(c => c.id === tabId ? { ...c, group_id: oldGroupId } : c));
        }
        console.error('Failed to pull tab out of group:', err);
      }
      return;
    }

    // Case 3: Reorder top-level items
    const topLevelItems = sidebarItems.filter(item => {
      if (item.item_type === 'graph_tab') {
        return !graphTabs.find(t => t.id === item.item_id)?.group_id;
      }
      if (item.item_type === 'combo') {
        return !comboSubscriptions.find(c => c.id === item.item_id)?.group_id;
      }
      return true;
    });
    const oldIndex = topLevelItems.findIndex(i => i.id === active.id);
    const newIndex = topLevelItems.findIndex(i => i.id === over.id);
    if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return;

    const reorderedTop = arrayMove(topLevelItems, oldIndex, newIndex)
      .map((item, i) => ({ ...item, display_order: (i + 1) * 10 }));

    // Optimistic update
    setSidebarItems(prev => {
      const grouped = prev.filter(item =>
        (item.item_type === 'graph_tab' && !!graphTabs.find(t => t.id === item.item_id)?.group_id) ||
        (item.item_type === 'combo' && !!comboSubscriptions.find(c => c.id === item.item_id)?.group_id)
      );
      return [...reorderedTop, ...grouped];
    });

    try {
      await votesAPI.reorderSidebarItems(
        reorderedTop.map(item => ({ id: item.id, display_order: item.display_order }))
      );
    } catch (err) {
      await refreshSidebarItems();
      console.error('Failed to reorder sidebar items:', err);
    }
  };

  // ─── Graph Tab Actions ───────────────────────────────────

  const handleCreateGraphTab = async () => {
    if (isGuest) {
      // Guest mode: ephemeral local-only tab
      guestTabCounter.current += 1;
      const newTab = {
        id: `guest-${guestTabCounter.current}`,
        tab_type: 'root',
        concept_id: null,
        path: [],
        view_mode: 'children',
        label: 'Root',
        group_id: null,
      };
      setGraphTabs(prev => [...prev, newTab]);
      setActiveTab({ type: 'graph', id: newTab.id });
      return;
    }
    try {
      const res = await votesAPI.createGraphTab('root', null, [], 'children', 'Root');
      const newTab = res.data.graphTab;
      setGraphTabs(prev => [...prev, newTab]);
      setActiveTab({ type: 'graph', id: newTab.id });
      await refreshSidebarItems();
    } catch (err) {
      console.error('Failed to create graph tab:', err);
    }
  };

  const handleCloseGraphTab = async (tabId) => {
    if (isGuest) {
      // Guest mode: just remove from local state
      setGraphTabs(prev => {
        const closedIndex = prev.findIndex(t => t.id === tabId);
        const remaining = prev.filter(t => t.id !== tabId);
        if (activeTab?.type === 'graph' && activeTab?.id === tabId) {
          if (remaining.length > 0) {
            const nextIndex = Math.min(closedIndex, remaining.length - 1);
            setActiveTab({ type: 'graph', id: remaining[nextIndex].id });
          } else {
            // Create a new ephemeral tab
            guestTabCounter.current += 1;
            const newTab = {
              id: `guest-${guestTabCounter.current}`,
              tab_type: 'root', concept_id: null, path: [],
              view_mode: 'children', label: 'Root', group_id: null,
            };
            setActiveTab({ type: 'graph', id: newTab.id });
            return [newTab];
          }
        }
        return remaining;
      });
      return;
    }
    try {
      await votesAPI.closeGraphTab(tabId);
      setGraphTabs(prev => {
        const closedIndex = prev.findIndex(t => t.id === tabId);
        const remaining = prev.filter(t => t.id !== tabId);

        // If we closed the active tab, switch to the adjacent tab (Chrome-style)
        if (activeTab?.type === 'graph' && activeTab?.id === tabId) {
          if (remaining.length > 0) {
            const nextIndex = Math.min(closedIndex, remaining.length - 1);
            setActiveTab({ type: 'graph', id: remaining[nextIndex].id });
          } else {
            createDefaultGraphTab();
          }
        }
        return remaining;
      });
      await refreshSidebarItems();
    } catch (err) {
      console.error('Failed to close graph tab:', err);
    }
  };

  const createDefaultGraphTab = async () => {
    try {
      const res = await votesAPI.createGraphTab('root', null, [], 'children', 'Root');
      const newTab = res.data.graphTab;
      setGraphTabs([newTab]);
      setActiveTab({ type: 'graph', id: newTab.id });
      await refreshSidebarItems();
    } catch (err) {
      console.error('Failed to auto-create graph tab:', err);
    }
  };

  const handleDuplicateGraphTab = async (tabId) => {
    const tab = graphTabs.find(t => t.id === tabId);
    if (!tab) return;
    if (isGuest) {
      guestTabCounter.current += 1;
      const newTab = {
        ...tab,
        id: `guest-${guestTabCounter.current}`,
      };
      setGraphTabs(prev => [...prev, newTab]);
      setActiveTab({ type: 'graph', id: newTab.id });
      return;
    }
    try {
      const res = await votesAPI.createGraphTab(
        tab.tab_type, tab.concept_id, tab.path, tab.view_mode, tab.label
      );
      const newTab = res.data.graphTab;
      setGraphTabs(prev => [...prev, newTab]);
      setActiveTab({ type: 'graph', id: newTab.id });
      await refreshSidebarItems();
    } catch (err) {
      console.error('Failed to duplicate graph tab:', err);
    }
  };

  const handleGraphTabNavigate = useCallback(async (tabId, updates) => {
    const normalized = {};
    if (updates.tabType !== undefined)   normalized.tab_type   = updates.tabType;
    if (updates.conceptId !== undefined) {
      normalized.concept_id = updates.conceptId;
      // Phase 71: in-tab navigation stays within the active community; the server
      // response below reconciles the authoritative value for cross-community tabs.
      normalized.community_id = updates.conceptId == null ? null : activeCommunityId;
    }
    if (updates.path !== undefined)      normalized.path       = updates.path;
    if (updates.viewMode !== undefined)  normalized.view_mode  = updates.viewMode;
    if (updates.label !== undefined)     normalized.label      = updates.label;

    // Phase 30c: Determine if this is a navigation change (not just a label update)
    const isNavChange = updates.conceptId !== undefined || updates.path !== undefined ||
                        updates.viewMode !== undefined || updates.tabType !== undefined;

    // 83c point 6: a plain navigation (a card click, breadcrumb, an own-page open)
    // drops any pending "show this card" request so it can't scroll later. A
    // show-in-place navigation sets navCardRef first, so it is kept. Label-only
    // updates (not a nav change) must NOT clear it.
    if (isNavChange && !navCardRef.current) setPendingShowCard(null);

    setGraphTabs(prev => {
      const updated = prev.map(t =>
        t.id === tabId ? { ...t, ...normalized } : t
      );

      // Phase 30c: Push browser history for navigation changes (not label-only, not popstate)
      if (isNavChange && !popstateInProgressRef.current) {
        const tab = updated.find(t => t.id === tabId);
        if (tab) {
          const state = {
            orcaNav: true,
            tabId: tab.id,
            tabType: tab.tab_type,
            conceptId: tab.concept_id,
            path: tab.path || [],
            viewMode: tab.view_mode || 'children',
          };
          // Phase 83: carry the target card into this entry so Forward/Back re-show it.
          if (navCardRef.current) { state.card = navCardRef.current; navCardRef.current = null; }
          const url = buildGraphTabUrl(tab.id, tab.tab_type, tab.concept_id, tab.path, tab.view_mode);
          window.history.pushState(state, '', url);
          document.title = 'orca';
        }
      }

      return updated;
    });

    // Guest mode: no DB persistence
    if (isGuest) return;

    try {
      const res = await votesAPI.updateGraphTab(tabId, updates);
      const serverTab = res?.data?.graphTab;
      if (serverTab) {
        setGraphTabs(prev => prev.map(t =>
          t.id === tabId ? { ...t, community_id: serverTab.community_id ?? null } : t
        ));
      }
    } catch (err) {
      console.error('Failed to update graph tab:', err);
    }
  }, [isGuest, activeCommunityId]);

  const handleOpenConceptTab = useCallback(async (conceptId, path, conceptName, attributeName, sourceCorpusTabId, viewMode, scrollToLinkId) => {
    const label = conceptName || 'Question';
    const tabType = conceptId ? 'concept' : 'root';
    const effectiveViewMode = viewMode || 'children';

    // Set pending scroll if a target link was specified (cross-concept instance navigation)
    if (scrollToLinkId) setPendingScrollLinkId(scrollToLinkId);

    // Check if a graph tab for this concept already exists — reuse it instead of creating a duplicate.
    // Uses graphTabsRef to read fresh state (avoids stale closure in useCallback).
    const currentTabs = graphTabsRef.current;
    const existingTab = conceptId
      ? currentTabs.find(t => t.concept_id === conceptId || t.concept_id === Number(conceptId))
      : null;
    if (existingTab) {
      // Navigate the existing tab to the requested path/viewMode
      const updates = { path: path || [], viewMode: effectiveViewMode };
      setGraphTabs(prev => prev.map(t =>
        t.id === existingTab.id ? { ...t, path: updates.path, view_mode: updates.viewMode, label } : t
      ));
      setActiveTab({ type: 'graph', id: existingTab.id });
      if (!isGuest) {
        votesAPI.updateGraphTab(existingTab.id, { path: updates.path, viewMode: updates.viewMode, label }).catch(() => {});
      }
      // Return the resolved tab so deep-link callers can adopt its community.
      return existingTab;
    }

    if (isGuest) {
      guestTabCounter.current += 1;
      // A guest tab carries no server community_id the way a logged-in tab does.
      // Resolve the concept's community (the same value the logged-in createGraphTab
      // path reads) so deep links adopt it and the tab isn't filtered out of the
      // sidebar once activeCommunityId is set. Fault-tolerant: on failure (or a root
      // tab with no concept) the tab keeps community_id null, matching old behavior.
      let communityId = null;
      if (conceptId != null) {
        const resp = await conceptsAPI.getConceptCommunity(conceptId).catch(() => null);
        communityId = resp?.data?.communityId ?? null;
      }
      const newTab = {
        id: `guest-${guestTabCounter.current}`,
        tab_type: tabType,
        concept_id: conceptId,
        path: path,
        view_mode: effectiveViewMode,
        label,
        group_id: null,
        community_id: communityId,
      };
      setGraphTabs(prev => [...prev, newTab]);
      setActiveTab({ type: 'graph', id: newTab.id });
      return newTab;
    }

    try {
      const res = await votesAPI.createGraphTab(tabType, conceptId, path, effectiveViewMode, label);
      const newTab = res.data.graphTab;

      setGraphTabs(prev => [...prev, newTab]);
      setActiveTab({ type: 'graph', id: newTab.id });
      await refreshSidebarItems();
      return newTab;
    } catch (err) {
      console.error('Failed to open concept tab:', err);
      return null;
    }
  }, [isGuest, tabGroups]);

  // ─── Phase 72d: graph-view overlay ────────────────────────
  // Opened from the page header (Root or Concept, both modes, guests included).
  // rootConceptId scopes the tree to one root (null → the whole community);
  // currentConceptId/currentPath highlight the question it was opened from.
  const handleOpenGraph = useCallback((rootConceptId, currentConceptId, currentPath) => {
    setGraphView({
      rootConceptId: rootConceptId == null ? null : rootConceptId,
      currentConceptId: currentConceptId == null ? null : currentConceptId,
      currentPath: currentPath || [],
    });
  }, []);

  // Phase-72 UI fix: open the Votes overlay from a page header (open communities,
  // logged-in users), replacing the old sidebar Votes button.
  const handleOpenVotes = useCallback(() => {
    setComboView(null);
    setVotesOpen(true);
  }, []);

  // ─── Phase 72e-2: owner feedback inbox ────────────────────
  const handleOpenInbox = useCallback((communityId) => {
    setFeedbackInbox(communityId || activeCommunityId);
  }, [activeCommunityId]);

  const handleCloseInbox = useCallback(() => {
    setFeedbackInbox(null);
    setInboxRefreshKey((k) => k + 1); // re-read the header's Inbox count
  }, []);

  // Close the content-area overlays (Communities, Votes, Graph, feedback Inbox) so a
  // tab chosen behind an overlay actually shows. Called only on the user actions that
  // switch to a tab — never on tab close, group expand, or app-driven tab changes
  // (loading, deep links, back/forward). The Inbox closes through handleCloseInbox so
  // its header count refreshes.
  const closeContentOverlays = useCallback(() => {
    setCommunitiesOpen(false);
    setVotesOpen(false);
    setGraphView(null);
    if (feedbackInbox != null) handleCloseInbox();
  }, [feedbackInbox, handleCloseInbox]);

  // Clicking a live inbox item: navigate to its page, then signal the target page
  // to open the relevant panel (a card's FeedbackPanel, or the page branch panel).
  const handleInboxNavigate = useCallback((nav) => {
    setFeedbackInbox(null);
    setInboxRefreshKey((k) => k + 1);
    if (!nav) return;
    // Phase 87a: a comment on a choice opens its discussion on "How this graph is made".
    if (nav.kind === 'choice') {
      const comm = communities.find((c) => c.id === activeCommunityId);
      if (comm) navigate(`/c/${comm.slug}/how?talk=${encodeURIComponent(nav.choiceKey)}#${nav.choiceKey}`);
      return;
    }
    const pending = nav.kind === 'card'
      ? { cardEdgeId: nav.cardEdgeId }
      : { pageEdgeId: nav.parentEdgeId == null ? null : nav.parentEdgeId };
    if (nav.conceptId != null) {
      handleOpenConceptTab(nav.conceptId, nav.path || [], undefined, undefined, undefined, 'children');
      setPendingFeedback(pending);
    } else {
      // Root list: activate a root tab in the active community.
      const rootTab = graphTabs.find(
        (t) => t.tab_type === 'root' && (t.concept_id == null) && (t.community_id === activeCommunityId || t.community_id == null)
      );
      if (rootTab) setActiveTab({ type: 'graph', id: rootTab.id });
      setPendingFeedback(pending);
    }
  }, [handleOpenConceptTab, graphTabs, activeCommunityId, communities, navigate]);

  // ─── Phase 83: open a question's card in place ────────────
  // Record the card the reader is leaving in the CURRENT history entry, so Back
  // returns to it. `sourceCard` is { conceptId, path } or null (a page, not a card).
  const recordSourceCard = useCallback((sourceCard) => {
    const st = window.history.state;
    if (st && st.orcaNav && sourceCard) {
      try { window.history.replaceState({ ...st, card: sourceCard }, ''); } catch (e) { /* ignore */ }
    }
  }, []);

  // 83c point 2: a target with no parent (a top-level question) has no community of
  // its own — a root tab carries none. Resolve the question's community and select it
  // exactly as /c/:slug does (which reuses the root tab), so the card can be shown on
  // the root list. Works for guests. Returns false when the community can't be found.
  const adoptCommunityForConcept = useCallback(async (conceptId) => {
    const resp = await conceptsAPI.getConceptCommunity(conceptId).catch(() => null);
    const cid = resp && resp.data ? resp.data.communityId : null;
    if (cid == null) return false;
    const community = (communitiesRef.current || []).find((c) => c.id === cid);
    if (community) { await handleSelectCommunity(community); return true; }
    setActiveCommunityId(cid);
    return true;
  }, [handleSelectCommunity]);

  // The one function that opens a card in place. target = { conceptId, path,
  // answerId }, where path is the question's graph_path (root to parent). From an
  // address it reuses/creates the parent page's tab; from inside a tab it uses the
  // active tab. Either way the target page's Concept/Root consumes pendingShowCard.
  const showCardInPlace = useCallback(async (target, { sourceCard = null, fromAddress = false } = {}) => {
    const path = target.path || [];
    const parentConceptId = path.length ? path[path.length - 1] : null;
    const parentPath = path.slice(0, -1);
    const card = { conceptId: target.conceptId, path, answerId: target.answerId != null ? target.answerId : null };

    if (fromAddress) {
      if (parentConceptId == null) {
        // Top-level question: adopt its community (reuses/opens the root tab), then
        // show the card on the root list (83c point 2).
        const ok = await adoptCommunityForConcept(target.conceptId);
        if (!ok) return null;
        setPendingShowCard({ ...card, smooth: false });
        return { adopted: true };
      }
      const tab = await handleOpenConceptTab(parentConceptId, parentPath);
      if (!tab) return null;
      if (tab.community_id != null) setActiveCommunityId(tab.community_id);
      setPendingShowCard({ ...card, smooth: false });
      return tab;
    }

    const cur = activeTabRef.current;
    if (!cur || cur.type !== 'graph') return null;
    const tab = graphTabsRef.current.find((t) => t.id === cur.id);
    const samePage = tab && (tab.concept_id == null ? null : tab.concept_id) === parentConceptId
      && arraysEqual(tab.path || [], parentPath);
    recordSourceCard(sourceCard);
    if (samePage) {
      // The page does not change — push a fresh entry carrying the target card.
      const state = {
        orcaNav: true, tabId: tab.id, tabType: tab.tab_type, conceptId: tab.concept_id,
        path: tab.path || [], viewMode: tab.view_mode || 'children', card,
      };
      const url = buildGraphTabUrl(tab.id, tab.tab_type, tab.concept_id, tab.path, tab.view_mode);
      try { window.history.pushState(state, '', url); } catch (e) { /* ignore */ }
      setPendingShowCard({ ...card, smooth: true });
    } else {
      navCardRef.current = card;
      handleGraphTabNavigate(cur.id, {
        tabType: parentConceptId ? 'concept' : 'root',
        conceptId: parentConceptId,
        path: parentPath,
        viewMode: 'children',
        ...(parentConceptId ? {} : { label: 'Root' }),
      });
      setPendingShowCard({ ...card, smooth: false });
    }
    return tab;
  }, [handleOpenConceptTab, handleGraphTabNavigate, recordSourceCard, adoptCommunityForConcept]);

  // The one function that decides rule 2: a question with sub-questions opens its
  // own page; otherwise its card opens in place. `subQuestionCount` comes from the
  // caller (placement lookup, search placement, graph node).
  const openQuestionByRule2 = useCallback(async (conceptId, path, opts = {}) => {
    const { answerId = null, subQuestionCount = 0, sourceCard = null, fromAddress = false, label } = opts;
    if (subQuestionCount > 0) {
      if (fromAddress) {
        const tab = await handleOpenConceptTab(conceptId, path || [], label);
        if (tab && tab.community_id != null) setActiveCommunityId(tab.community_id);
        return tab;
      }
      const cur = activeTabRef.current;
      recordSourceCard(sourceCard);
      if (cur && cur.type === 'graph') {
        handleGraphTabNavigate(cur.id, {
          tabType: 'concept', conceptId, path: path || [], viewMode: 'children',
          ...(label ? { label } : {}),
        });
        return null;
      }
      return handleOpenConceptTab(conceptId, path || [], label);
    }
    return showCardInPlace({ conceptId, path: path || [], answerId }, { sourceCard, fromAddress });
  }, [handleOpenConceptTab, handleGraphTabNavigate, showCardInPlace, recordSourceCard]);

  // Rule 2 from a bare concept id (the "Also asked in" bridge, possibly in another
  // community): ask the server where the question sits now, then apply rule 2 from
  // an address (reuse/create a tab, adopt the community).
  const openQuestionFromConceptId = useCallback(async (conceptId) => {
    try {
      const { data } = await conceptsAPI.getConceptPlacement(conceptId);
      const path = Array.isArray(data?.path) ? data.path.map(Number) : [];
      const curated = data?.communityMode === 'curated';
      const placed = data?.status === 'exact' || data?.status === 'moved';
      if (curated && placed) {
        await openQuestionByRule2(conceptId, path, { subQuestionCount: data.subQuestionCount || 0, fromAddress: true });
        return;
      }
    } catch (e) { /* fall through to today's behaviour */ }
    // Open community, unresolved, or failure: open the question's own page as before.
    const tab = await handleOpenConceptTab(conceptId, []);
    if (tab && tab.community_id != null) setActiveCommunityId(tab.community_id);
  }, [openQuestionByRule2, handleOpenConceptTab]);

  // Navigate the current tab to a question from the graph overlay. Mirrors a
  // card click: a graph tab is navigated in place (a root-list tab becomes a
  // concept view); otherwise a concept tab is opened/reused.
  const handleGraphNavigate = useCallback((conceptId, path, name, opts = {}) => {
    // Phase 83: curated graph view obeys rule 2 — a question with no sub-questions
    // opens its card in place. Open communities are unchanged.
    if (opts.curated) {
      openQuestionByRule2(conceptId, path || [], { subQuestionCount: opts.subQuestionCount || 0, label: name || 'Question' });
      return;
    }
    if (activeTab?.type === 'graph') {
      handleGraphTabNavigate(activeTab.id, {
        tabType: 'concept',
        conceptId,
        path: path || [],
        viewMode: 'children',
        label: name || 'Question',
      });
    } else {
      handleOpenConceptTab(conceptId, path || [], name, undefined, undefined, 'children');
    }
  }, [activeTab, handleGraphTabNavigate, handleOpenConceptTab, openQuestionByRule2]);

  // ─── Combo Subscribe/Unsubscribe (Phase 39b) ──────────────

  const reloadComboSubscriptions = useCallback(async () => {
    try {
      const [subsRes, myCombosRes] = await Promise.all([
        combosAPI.getSubscriptions().catch(() => ({ data: { subscriptions: [] } })),
        combosAPI.getMyCombos().catch(() => ({ data: { combos: [] } })),
      ]);
      setComboSubscriptions((subsRes.data.subscriptions || []).map(sub => ({
        id: sub.id,
        combo_id: sub.id,
        name: sub.name,
        subscriber_count: sub.subscriber_count,
        group_id: sub.group_id || null,
      })));
      setOwnedCombos(myCombosRes.data.combos || []);
      await refreshSidebarItems();
    } catch (err) {
      // non-critical
    }
  }, []);

  // Phase 67: situations open as tabs (like graph tabs), not via subscription.
  // "Open" is idempotent — the backing combo_subscriptions row + sidebar item
  // are created if absent (409 = already open → just activate the tab).
  const handleOpenSituationTab = useCallback(async (comboId, comboName) => {
    if (isGuest) {
      handleRequestLogin();
      return;
    }
    try {
      await combosAPI.subscribe(comboId);
      const newSub = { id: comboId, combo_id: comboId, name: comboName };
      setComboSubscriptions(prev =>
        prev.some(s => s.id === comboId) ? prev : [...prev, newSub]
      );
      setActiveTab({ type: 'combo', id: comboId });
      setComboView(null);
      await refreshSidebarItems();
    } catch (err) {
      if (err.response?.status === 409) {
        // Already open — just switch to the tab.
        setActiveTab({ type: 'combo', id: comboId });
        setComboView(null);
      } else if (err.response?.status === 401) {
        handleRequestLogin();
      } else {
        alert(err.response?.data?.error || 'Failed to open situation');
      }
    }
  }, [isGuest, handleRequestLogin]);

  const handleNavigateToSituation = useCallback((comboId, comboName) => {
    handleOpenSituationTab(comboId, comboName || '');
  }, [handleOpenSituationTab]);

  // Phase 67: close a situation tab (the sidebar X), mirroring handleCloseGraphTab.
  const handleCloseSituationTab = useCallback(async (comboId) => {
    try {
      await combosAPI.unsubscribe(comboId);
      setComboSubscriptions(prev => {
        const remaining = prev.filter(s => s.id !== comboId);
        if (activeTab?.type === 'combo' && activeTab?.id === comboId) {
          if (graphTabs.length > 0) {
            setActiveTab({ type: 'graph', id: graphTabs[0].id });
          } else if (remaining.length > 0) {
            setActiveTab({ type: 'combo', id: remaining[0].id });
          } else {
            createDefaultGraphTab();
          }
        }
        return remaining;
      });
      await refreshSidebarItems();
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to close situation');
    }
  }, [activeTab, graphTabs]);

  // ─── Tab Group Actions (Phase 5d) ─────────────────────────

  const handleCreateGroup = async (name) => {
    try {
      const res = await votesAPI.createTabGroup(name || 'Group');
      const newGroup = res.data.tabGroup;
      setTabGroups(prev => [...prev, newGroup]);
      await refreshSidebarItems();
      return newGroup;
    } catch (err) {
      console.error('Failed to create tab group:', err);
      return null;
    }
  };

  const handleRenameGroup = async () => {
    const name = groupRenameValue.trim();
    if (!name || !renamingGroupId) return;
    try {
      await votesAPI.renameTabGroup(renamingGroupId, name);
      setTabGroups(prev => prev.map(g =>
        g.id === renamingGroupId ? { ...g, name } : g
      ));
      setRenamingGroupId(null);
      setGroupRenameValue('');
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to rename group');
    }
  };

  const handleGroupRenameKeyDown = (e) => {
    if (e.key === 'Enter') handleRenameGroup();
    if (e.key === 'Escape') { setRenamingGroupId(null); setGroupRenameValue(''); }
  };

  const handleDeleteGroup = async (groupId) => {
    const group = tabGroups.find(g => g.id === groupId);
    if (!group) return;
    if (!window.confirm(`Delete group "${group.name}"? Tabs inside will become ungrouped.`)) return;
    try {
      await votesAPI.deleteTabGroup(groupId);
      setTabGroups(prev => prev.filter(g => g.id !== groupId));
      // Ungroup all graph tabs that were in this group
      setGraphTabs(prev => prev.map(t =>
        t.group_id === groupId ? { ...t, group_id: null } : t
      ));
      await refreshSidebarItems();
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to delete group');
    }
  };

  const handleToggleGroup = async (groupId) => {
    const group = tabGroups.find(g => g.id === groupId);
    if (!group) return;
    const newExpanded = !group.is_expanded;
    // Optimistic update
    setTabGroups(prev => prev.map(g =>
      g.id === groupId ? { ...g, is_expanded: newExpanded } : g
    ));
    try {
      await votesAPI.toggleTabGroup(groupId, newExpanded);
    } catch (err) {
      // Revert on failure
      setTabGroups(prev => prev.map(g =>
        g.id === groupId ? { ...g, is_expanded: !newExpanded } : g
      ));
    }
  };

  const handleAddTabToGroup = async (tabType, tabId, groupId) => {
    try {
      await votesAPI.addTabToGroup(tabType, tabId, groupId);
      if (tabType === 'corpus') {
        setCorpusTabs(prev => prev.map(t =>
          t.id === tabId ? { ...t, group_id: groupId } : t
        ));
      } else if (tabType === 'combo') {
        setComboSubscriptions(prev => prev.map(c =>
          c.id === tabId ? { ...c, group_id: groupId } : c
        ));
      } else {
        setGraphTabs(prev => prev.map(t =>
          t.id === tabId ? { ...t, group_id: groupId } : t
        ));
      }
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to add tab to group');
    }
  };

  const handleRemoveTabFromGroup = async (tabType, tabId) => {
    try {
      await votesAPI.removeTabFromGroup(tabType, tabId);
      if (tabType === 'corpus') {
        setCorpusTabs(prev => prev.map(t =>
          t.id === tabId ? { ...t, group_id: null } : t
        ));
      } else if (tabType === 'combo') {
        setComboSubscriptions(prev => prev.map(c =>
          c.id === tabId ? { ...c, group_id: null } : c
        ));
      } else {
        setGraphTabs(prev => prev.map(t =>
          t.id === tabId ? { ...t, group_id: null } : t
        ));
      }
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to remove tab from group');
    }
  };

  // Create a new group and immediately add the right-clicked tab to it
  const handleGroupFromContextMenu = async (tabType, tabId) => {
    const groupName = window.prompt('Group name:');
    if (!groupName?.trim()) return;
    const group = await handleCreateGroup(groupName.trim());
    if (group) {
      await handleAddTabToGroup(tabType, tabId, group.id);
    }
  };

  // ─── Context Menu ───────────────────────────────────────

  const handleTabContextMenu = (e, tabType, tabId) => {
    e.preventDefault();
    const menuWidth = 240;
    const menuHeight = 200;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 8);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 8);
    setContextMenu({ x, y, tabType, tabId });
  };

  const handleGroupContextMenu = (e, groupId) => {
    e.preventDefault();
    const menuWidth = 240;
    const menuHeight = 150;
    const x = Math.min(e.clientX, window.innerWidth - menuWidth - 8);
    const y = Math.min(e.clientY, window.innerHeight - menuHeight - 8);
    setContextMenu({ x, y, groupId, tabType: 'group' });
  };

  const handleContextMenuAction = (action) => {
    if (!contextMenu) return;
    const { tabType, tabId, groupId } = contextMenu;

    if (action === 'duplicate' && tabType === 'graph') {
      handleDuplicateGraphTab(tabId);
    } else if (action === 'newWindow') {
      if (tabType === 'graph') {
        const tab = graphTabs.find(t => t.id === tabId);
        if (tab) {
          const url = tab.concept_id
            ? `/concept/${tab.concept_id}${tab.path?.length ? '?path=' + tab.path.join(',') : ''}`
            : '/';
          window.open(url, '_blank');
        }
      }
    } else if (action === 'close' && tabType === 'graph') {
      handleCloseGraphTab(tabId);
    } else if (action === 'createGroup') {
      handleGroupFromContextMenu(tabType, tabId);
    } else if (action === 'addToGroup') {
      if (tabGroups.length === 0) {
        handleGroupFromContextMenu(tabType, tabId);
      } else {
        const groupNames = tabGroups.map((g, i) => `${i + 1}. ${g.name}`).join('\n');
        const choice = window.prompt(`Add to which group?\n${groupNames}\n\nEnter number (or type a new name to create):`);
        if (!choice?.trim()) { setContextMenu(null); return; }
        const idx = parseInt(choice) - 1;
        if (idx >= 0 && idx < tabGroups.length) {
          handleAddTabToGroup(tabType, tabId, tabGroups[idx].id);
        } else {
          handleCreateGroup(choice.trim()).then(group => {
            if (group) handleAddTabToGroup(tabType, tabId, group.id);
          });
        }
      }
    } else if (action === 'removeFromGroup') {
      handleRemoveTabFromGroup(tabType, tabId);
    } else if (action === 'renameGroup' && tabType === 'group') {
      setRenamingGroupId(groupId);
      const group = tabGroups.find(g => g.id === groupId);
      setGroupRenameValue(group?.name || '');
    } else if (action === 'deleteGroup' && tabType === 'group') {
      handleDeleteGroup(groupId);
    }

    setContextMenu(null);
  };

  // ─── Tab Bar Layout Logic ──────────────────────────────

  // Check if a group contains the active tab
  const groupContainsActiveTab = (group) => {
    if (!activeTab) return false;
    if (activeTab.type === 'graph') {
      return graphTabs.some(t => t.id === activeTab.id && t.group_id === group.id);
    }
    if (activeTab.type === 'combo') {
      return comboSubscriptions.some(c => c.id === activeTab.id && c.group_id === group.id);
    }
    return false;
  };

  // ─── Render ─────────────────────────────────────────────

  const isActiveTab = (type, id) =>
    activeTab?.type === type && activeTab?.id === id;

  if (loading || authLoading) {
    return (
      <div style={styles.container}>
        <div style={styles.loading}>Loading...</div>
      </div>
    );
  }

  // Phase 72a: the active community's full record (mode, ownership, slug) for
  // gating create/vote affordances and the Share / owners controls on Root.
  const activeCommunity = communities.find((c) => c.id === activeCommunityId) || null;

  // Phase 71: a graph tab belongs to the active community if its concept does.
  // Root tabs (and tabs whose concept was deleted) are community-agnostic and always shown.
  const tabInActiveCommunity = (tab) => {
    if (!tab) return false;
    if (tab.tab_type === 'root' || tab.concept_id == null) return true;
    if (activeCommunityId == null) return true; // community not resolved yet
    return tab.community_id === activeCommunityId;
  };
  const groupHasVisibleMembers = (groupId) =>
    graphTabs.some(t => t.group_id === groupId && tabInActiveCommunity(t)) ||
    comboSubscriptions.some(c => c.group_id === groupId);

  // Sidebar: Graph tabs split by group membership (used by guest mode + group rendering)
  const ungroupedGraphTabs = graphTabs.filter(t => !t.group_id && tabInActiveCommunity(t));

  // DnD: top-level items and their sortable IDs (Phase 19c)
  const topLevelSidebarItems = sidebarItems.filter(item => {
    if (item.item_type === 'graph_tab') {
      const tab = graphTabs.find(t => t.id === item.item_id);
      return tab && !tab.group_id && tabInActiveCommunity(tab);
    }
    if (item.item_type === 'combo') {
      return !comboSubscriptions.find(c => c.id === item.item_id)?.group_id;
    }
    if (item.item_type === 'group') {
      return groupHasVisibleMembers(item.item_id);
    }
    return true;
  });
  const topLevelSortableIds = topLevelSidebarItems.map(i => i.id);

  // Drag overlay ghost
  const activeDragItem = activeDragId != null ? sidebarItems.find(i => i.id === activeDragId) : null;
  const activeDragLabel = activeDragItem
    ? activeDragItem.item_type === 'combo' ? comboSubscriptions.find(c => c.id === activeDragItem.item_id)?.name
    : activeDragItem.item_type === 'group' ? tabGroups.find(g => g.id === activeDragItem.item_id)?.name
    : activeDragItem.item_type === 'graph_tab' ? graphTabs.find(t => t.id === activeDragItem.item_id)?.label
    : null
    : null;
  const activeDragOverlay = activeDragLabel ? (
    <div style={styles.dragOverlay}>{activeDragLabel}</div>
  ) : null;

  // Render a sidebar item for a combo tab (Phase 39b). `phone` applies the taller
  // drawer row styling and closes the drawer after selecting the tab.
  const renderSidebarComboItem = (combo, phone = false) => {
    const isActive = isActiveTab('combo', combo.id);

    return (
      <div
        key={`combo-${combo.id}`}
        style={{
          ...styles.sidebarItem,
          ...(isActive ? styles.sidebarItemActive : {}),
          ...(phone ? styles.sidebarItemPhone : {}),
        }}
        onClick={() => {
          closeContentOverlays();
          setActiveTab({ type: 'combo', id: combo.id });
          setComboView(null);
          if (phone) closeDrawer();
        }}
        onContextMenu={(e) => handleTabContextMenu(e, 'combo', combo.id)}
        title={`${combo.name} — right-click for options`}
      >
        <span style={styles.sidebarArrowPlaceholder} />
        <span style={styles.sidebarItemLabel}>{combo.name}</span>
        <button
          style={phone ? { ...styles.sidebarCloseButton, ...styles.sidebarCloseButtonPhone } : styles.sidebarCloseButton}
          onClick={(e) => { e.stopPropagation(); handleCloseSituationTab(combo.id); }}
          title="Close situation"
        >{'✕'}</button>
      </div>
    );
  };

  // Render a sidebar item for a graph tab. `phone` applies the taller drawer row
  // styling and closes the drawer after selecting the tab (not when closing it).
  const renderSidebarGraphItem = (tab, depth = 0, phone = false) => {
    const isActive = isActiveTab('graph', tab.id);

    return (
      <div
        key={`graph-${tab.id}`}
        style={{
          ...styles.sidebarItem,
          paddingLeft: `${12 + depth * 16}px`,
          ...(isActive ? styles.sidebarItemActive : {}),
          ...(phone ? styles.sidebarItemPhone : {}),
        }}
        onClick={() => { closeContentOverlays(); setActiveTab({ type: 'graph', id: tab.id }); setComboView(null); if (phone) closeDrawer(); }}
        onContextMenu={(e) => handleTabContextMenu(e, 'graph', tab.id)}
        title={`${tab.label} — right-click for options`}
      >
        <span style={styles.sidebarArrowPlaceholder} />
        <span style={styles.sidebarGraphIcon}>⬡</span>
        <span style={styles.sidebarItemLabel}>{tab.label}</span>
        <button
          style={phone ? { ...styles.sidebarCloseButton, ...styles.sidebarCloseButtonPhone } : styles.sidebarCloseButton}
          onClick={(e) => { e.stopPropagation(); handleCloseGraphTab(tab.id); }}
          title="Close tab"
        >{'\u2715'}</button>
      </div>
    );
  };

  // Render a sidebar group. sidebarItemId is the sidebar_items.id for DnD.
  // `phone` (drawer) uses the non-DnD path with taller rows.
  const renderSidebarGroup = (group, sidebarItemId = null, phone = false) => {
    const isExpanded = group.is_expanded;
    const memberGraph = graphTabs.filter(t => t.group_id === group.id && tabInActiveCommunity(t));
    const memberCombos = comboSubscriptions.filter(c => c.group_id === group.id);
    // Sidebar item IDs for member graph tabs (for the inner SortableContext)
    const memberGraphSidebarIds = memberGraph
      .map(tab => sidebarItems.find(si => si.item_type === 'graph_tab' && si.item_id === tab.id)?.id)
      .filter(Boolean);
    const hasActiveInside = groupContainsActiveTab(group);
    const memberCount = memberGraph.length + memberCombos.length;
    // Phase 71: hide a group with no members in the active community.
    if (memberCount === 0) return null;
    // Amber highlight when a graph_tab is dragged over this group
    const isDropTarget = overGroupItemId != null && overGroupItemId === sidebarItemId;

    const renderHeader = (dragHandleProps = {}) => (
      <div
        {...dragHandleProps}
        style={{
          ...styles.sidebarItem,
          ...styles.sidebarGroupHeader,
          ...(hasActiveInside && !isExpanded ? styles.sidebarItemActive : {}),
          ...(isDropTarget ? styles.sidebarDropTarget : {}),
          ...(phone ? styles.sidebarItemPhone : {}),
        }}
        onClick={() => handleToggleGroup(group.id)}
        onContextMenu={(e) => handleGroupContextMenu(e, group.id)}
        onDoubleClick={() => {
          setRenamingGroupId(group.id);
          setGroupRenameValue(group.name);
        }}
        title={`${group.name} (${memberCount} tab${memberCount !== 1 ? 's' : ''}) — right-click for options`}
      >
        <span style={styles.sidebarArrow}>{isExpanded ? '▾' : '▸'}</span>
        {renamingGroupId === group.id ? (
          <input
            ref={groupRenameInputRef}
            value={groupRenameValue}
            onChange={(e) => setGroupRenameValue(e.target.value)}
            onKeyDown={handleGroupRenameKeyDown}
            onBlur={handleRenameGroup}
            onClick={(e) => e.stopPropagation()}
            style={styles.sidebarRenameInput}
            maxLength={255}
          />
        ) : (
          <>
            <span style={styles.sidebarItemLabel}>{group.name}</span>
            <span style={styles.sidebarGroupCount}>{memberCount}</span>
          </>
        )}
      </div>
    );

    const renderMembers = (withDnd) => (
      <>
        {/* Combo members in group (not DnD-sortable within group) */}
        {memberCombos.map(combo => (
          <div key={`combo-g-${combo.id}`} style={{ paddingLeft: '16px' }}>
            {renderSidebarComboItem(combo, phone)}
          </div>
        ))}
        {/* Graph tab members in group */}
        {withDnd && memberGraphSidebarIds.length > 0 ? (
          <GroupMemberContext ids={memberGraphSidebarIds}>
            {memberGraph.map(tab => {
              const si = sidebarItems.find(s => s.item_type === 'graph_tab' && s.item_id === tab.id);
              if (!si) return renderSidebarGraphItem(tab, 1, phone);
              return (
                <SortableItem key={si.id} id={si.id}>
                  {renderSidebarGraphItem(tab, 1, phone)}
                </SortableItem>
              );
            })}
          </GroupMemberContext>
        ) : (
          memberGraph.map(tab => renderSidebarGraphItem(tab, 1, phone))
        )}
      </>
    );

    if (sidebarItemId != null) {
      return (
        <SortableGroupWrapper key={`group-${group.id}`} id={sidebarItemId}>
          {({ dragHandleProps }) => (
            <div>
              {renderHeader(dragHandleProps)}
              {isExpanded && renderMembers(true)}
            </div>
          )}
        </SortableGroupWrapper>
      );
    }
    return (
      <div key={`group-${group.id}`}>
        {renderHeader()}
        {isExpanded && renderMembers(false)}
      </div>
    );
  };

  // ─── Phone menu drawer helpers ────────────────────────────
  // The page-link rows (same set as the desktop header), the "static page" flag
  // (info / legal / contact / question-extraction / What changed), and whether the
  // drawer should show the graph-nav section (Communities + tabs + new graph).
  const isStaticPage = !!infoSlug || isLegalPage || isContactPage || isQuestionExtractionPage || isFullCommunityPage;
  const showDrawerGraphNav = !isStaticPage && !isOutreachMode;
  const drawerPageLinks = [
    { label: 'Use Orca', path: '/', active: !infoSlug && !isLegalPage && !isContactPage && !isQuestionExtractionPage && !isFullCommunityPage },
    { label: 'Thoroughly Conscious Ignorance', path: '/thoroughly-conscious-ignorance', active: infoSlug === 'thoroughly-conscious-ignorance' },
    { label: 'What is Orca?', path: '/using-orca', active: infoSlug === 'using-orca' },
    { label: 'Question Extraction Tool', path: '/question-extraction', active: isQuestionExtractionPage },
    ...(!isOutreachMode ? [{ label: 'Legal/Copyright Info', path: '/legal', active: isLegalPage }] : []),
    { label: 'Contact Me', path: '/contact', active: isContactPage },
  ];

  // The tab list for the drawer, rendered WITHOUT the drag-and-drop wrappers (so
  // touch scrolling works), reusing the same item/group renderers in `phone` mode.
  const renderDrawerTabTree = () => {
    if (isGuest) {
      return ungroupedGraphTabs.map(tab => renderSidebarGraphItem(tab, 0, true));
    }
    if (sidebarItems.length > 0) {
      return topLevelSidebarItems.map(item => {
        if (item.item_type === 'group') {
          const group = tabGroups.find(g => g.id === item.item_id);
          if (!group) return null;
          return renderSidebarGroup(group, null, true);
        }
        if (item.item_type === 'combo') {
          const combo = comboSubscriptions.find(c => c.id === item.item_id);
          if (!combo) return null;
          return renderSidebarComboItem(combo, true);
        }
        if (item.item_type === 'graph_tab') {
          const tab = graphTabs.find(t => t.id === item.item_id);
          if (!tab || tab.group_id) return null;
          return renderSidebarGraphItem(tab, 0, true);
        }
        return null;
      });
    }
    // Fallback: sidebar order not loaded.
    return [
      ...comboSubscriptions.map(c => ({ item_type: 'combo', item_id: c.id, _key: `cb-${c.id}` })),
      ...tabGroups.map(g => ({ item_type: 'group', item_id: g.id, _key: `g-${g.id}` })),
      ...graphTabs.filter(t => !t.group_id && tabInActiveCommunity(t)).map(t => ({ item_type: 'graph_tab', item_id: t.id, _key: `gt-${t.id}` })),
    ].map(item => {
      if (item.item_type === 'combo') return renderSidebarComboItem(comboSubscriptions.find(c => c.id === item.item_id), true);
      if (item.item_type === 'group') return renderSidebarGroup(tabGroups.find(g => g.id === item.item_id), null, true);
      if (item.item_type === 'graph_tab') return renderSidebarGraphItem(graphTabs.find(t => t.id === item.item_id), 0, true);
      return null;
    });
  };

  return (
    <div style={styles.container}>
      {/* Header */}
      <header style={styles.header}>
        <div style={styles.headerContent}>
          {isPhone ? (
            // Phone: just "orca" + a Menu button (guests also get Log in, except in
            // outreach mode). The nav links and account controls move into the drawer.
            <>
              <h1 style={styles.title} onClick={() => navigate('/')} role="button" tabIndex={0}>orca</h1>
              <div style={styles.userSection}>
                {!isOutreachMode && isGuest && (
                  <button onClick={() => { setLoginModalTab('login'); setLoginModalNotice(''); setShowLoginModal(true); }} style={styles.loginButton}>Log in</button>
                )}
                <button
                  ref={menuButtonRef}
                  onClick={() => setDrawerOpen(o => !o)}
                  style={styles.menuButton}
                  aria-expanded={drawerOpen}
                  aria-label="Menu"
                >Menu</button>
              </div>
            </>
          ) : (
            <>
              <div style={styles.titleRow}>
                <h1 style={styles.title} onClick={() => navigate('/')} role="button" tabIndex={0}>orca</h1>
                <button style={{ ...styles.navLink, ...(!infoSlug && !isLegalPage && !isContactPage && !isQuestionExtractionPage && !isFullCommunityPage ? styles.navLinkActive : {}) }} onClick={() => navigate('/')}>Use Orca</button>
                <button style={{ ...styles.navLink, ...(infoSlug === 'thoroughly-conscious-ignorance' ? styles.navLinkActive : {}) }} onClick={() => navigate('/thoroughly-conscious-ignorance')}>Thoroughly Conscious Ignorance</button>
                <button style={{ ...styles.navLink, ...(infoSlug === 'using-orca' ? styles.navLinkActive : {}) }} onClick={() => navigate('/using-orca')}>What is Orca?</button>
                <button style={{ ...styles.navLink, ...(isQuestionExtractionPage ? styles.navLinkActive : {}) }} onClick={() => navigate('/question-extraction')}>Question Extraction Tool</button>
                {!isOutreachMode && <button style={{ ...styles.navLink, ...(isLegalPage ? styles.navLinkActive : {}) }} onClick={() => navigate('/legal')}>Legal/Copyright Info</button>}
                <button style={{ ...styles.navLink, ...(isContactPage ? styles.navLinkActive : {}) }} onClick={() => navigate('/contact')}>Contact Me</button>
              </div>
              {isOutreachMode ? null : isGuest ? (
                <div style={styles.userSection}>
                  <button onClick={() => { setLoginModalTab('login'); setLoginModalNotice(''); setShowLoginModal(true); }} style={styles.loginButton}>Log in</button>
                  <button onClick={() => { setLoginModalTab('signup'); setLoginModalNotice(''); setShowLoginModal(true); }} style={styles.signupButton}>Sign up</button>
                </div>
              ) : (
                <div style={styles.userSection}>
                  <span
                    style={styles.username}
                    onClick={() => navigate(`/profile/${user?.id}`)}
                    role="button"
                    tabIndex={0}
                    onMouseEnter={e => { e.currentTarget.style.textDecoration = 'underline'; }}
                    onMouseLeave={e => { e.currentTarget.style.textDecoration = 'none'; }}
                  >{user?.username}</span>
                  <div ref={accountMenuRef} style={{ position: 'relative' }}>
                    <button
                      onClick={() => setShowAccountMenu(prev => !prev)}
                      style={styles.logoutButton}
                    >
                      Log out ▾
                    </button>
                    {showAccountMenu && (
                      <div style={styles.accountDropdown}>
                        <button
                          style={styles.accountDropdownItem}
                          onMouseEnter={e => { e.currentTarget.style.backgroundColor = '#f0ece4'; }}
                          onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; }}
                          onClick={() => { setShowAccountMenu(false); logout(); }}
                        >Log out</button>
                        <button
                          style={styles.accountDropdownItem}
                          onMouseEnter={e => { e.currentTarget.style.backgroundColor = '#f0ece4'; }}
                          onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; }}
                          onClick={() => { setShowAccountMenu(false); logoutEverywhere(); }}
                        >Log out everywhere</button>
                        <button
                          style={styles.accountDropdownItem}
                          onMouseEnter={e => { e.currentTarget.style.backgroundColor = '#f0ece4'; }}
                          onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; }}
                          onClick={() => { setShowAccountMenu(false); setShowDeleteFlow(true); }}
                        >Delete account</button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </header>

      {/* Phone menu drawer — rendered outside <header>, above the graph overlay. */}
      {isPhone && drawerOpen && (
        <>
          <div style={styles.drawerBackdrop} onClick={closeDrawer} />
          <div
            ref={drawerRef}
            tabIndex={-1}
            role="dialog"
            aria-label="Menu"
            style={styles.drawer}
          >
            <div style={styles.drawerHeader}>
              <span style={styles.drawerTitle}>Menu</span>
              <button style={styles.drawerCloseButton} onClick={closeDrawer}>Close</button>
            </div>

            {/* (a) Graph layout only: Communities, tabs and groups, + New graph. */}
            {showDrawerGraphNav && (
              <div style={styles.drawerSection}>
                <button
                  style={styles.drawerCommunitiesButton}
                  onClick={() => { setCommunitiesOpen(true); closeDrawer(); }}
                  title="Browse and switch research communities"
                >{activeCommunityName ? `Community: ${activeCommunityName}` : 'Communities'}</button>
                <div>{renderDrawerTabTree()}</div>
                <button
                  style={styles.drawerNewGraphButton}
                  onClick={() => { closeContentOverlays(); handleCreateGraphTab(); closeDrawer(); }}
                  title="Open a new graph tab"
                >+ New graph</button>
              </div>
            )}

            {/* (b) Page links (same as the desktop header). */}
            <div style={styles.drawerSection}>
              {drawerPageLinks.map(link => (
                <button
                  key={link.path}
                  style={{ ...styles.drawerNavLink, ...(link.active ? styles.drawerNavLinkActive : {}) }}
                  onClick={() => { navigate(link.path); closeDrawer(); }}
                >{link.label}</button>
              ))}
            </div>

            {/* (c) Account (everywhere except outreach mode). */}
            {!isOutreachMode && (
              <div style={styles.drawerSection}>
                {isGuest ? (
                  <>
                    <button style={styles.drawerNavLink} onClick={() => { setLoginModalTab('login'); setLoginModalNotice(''); setShowLoginModal(true); closeDrawer(); }}>Log in</button>
                    <button style={styles.drawerNavLink} onClick={() => { setLoginModalTab('signup'); setLoginModalNotice(''); setShowLoginModal(true); closeDrawer(); }}>Sign up</button>
                  </>
                ) : (
                  <>
                    <button style={styles.drawerNavLink} onClick={() => { navigate(`/profile/${user?.id}`); closeDrawer(); }}>{user?.username}</button>
                    <button style={styles.drawerNavLink} onClick={() => { closeDrawer(); logout(); }}>Log out</button>
                    <button style={styles.drawerNavLink} onClick={() => { closeDrawer(); logoutEverywhere(); }}>Log out everywhere</button>
                    <button style={styles.drawerNavLink} onClick={() => { closeDrawer(); setShowDeleteFlow(true); }}>Delete account</button>
                  </>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* Phase 65a: Unavailable link toast. Phase 80c: a string sets a specific message
          (e.g. "This question no longer exists."); `true` keeps the generic wording. */}
      {unavailableLinkToast && (
        <div style={styles.unavailableLinkToast}>{typeof unavailableLinkToast === 'string' ? unavailableLinkToast : 'That link is no longer available.'}</div>
      )}

      {/* Phase 30g: Info pages replace normal layout */}
      {/* Legal pages also replace normal layout */}
      {infoSlug || isLegalPage || isContactPage || isQuestionExtractionPage || isFullCommunityPage ? (
        <div style={styles.mainLayout}>
          <div style={styles.contentArea}>
            {isChangesPage && <CommunityChanges onRequestLogin={handleRequestLogin} />}
            {isHowPage && <CommunityHow onRequestLogin={handleRequestLogin} />}
            {isThreadsPage && <CommunityThreads onRequestLogin={handleRequestLogin} />}
            {infoSlug && <InfoPage slug={infoSlug} onRequestLogin={handleRequestLogin} />}
            {location.pathname === '/contact' && <ContactPage />}
            {location.pathname === '/question-extraction' && <QuestionExtractionPage />}
            {location.pathname === '/legal' && <LegalPage />}
            {location.pathname === '/terms' && <TermsPage />}
            {location.pathname === '/privacy' && <PrivacyPage />}
            {location.pathname === '/copyright' && <CopyrightPage />}
            {location.pathname === '/copyright-policy' && <CopyrightPolicyPage />}
            {location.pathname === '/report-infringement' && <InfringementNoticePage />}
            {location.pathname === '/counter-notice' && <CounterNoticePage />}

            {location.pathname === '/admin/legal' && <AdminLegalRemovalsPanel />}
          </div>
        </div>
      ) : isOutreachMode ? (
      <div style={styles.mainLayout}>
        <div style={styles.contentArea}>
          <OutreachLanding />
        </div>
      </div>
      ) : (
      /* Main layout: Sidebar + Content */
      <div style={styles.mainLayout}>
        {/* ─── Sidebar ─── (hidden on phones; the menu drawer replaces it) */}
        {!isPhone && !sidebarCollapsed && (
          <nav style={styles.sidebar}>
            {/* Action buttons at top */}
            <div style={styles.sidebarActions}>
              <button
                onClick={() => setCommunitiesOpen(true)}
                style={styles.sidebarActionButton}
                title="Browse and switch research communities"
              >{activeCommunityName ? `Community: ${activeCommunityName}` : 'Communities'}</button>
            </div>

            <div style={styles.sidebarDivider} />

            {/* Scrollable tree area */}
            <div style={styles.sidebarTree}>
              {isGuest ? (
                // Guests: simple ephemeral graph tab list (no DnD)
                ungroupedGraphTabs.map(tab => renderSidebarGraphItem(tab))
              ) : sidebarItems.length > 0 ? (
                // Logged in with sidebar order: DnD-enabled unified list
                <SidebarDndContext
                  topLevelIds={topLevelSortableIds}
                  onDragStart={handleDragStart}
                  onDragOver={handleDragOver}
                  onDragEnd={handleDragEnd}
                  overlayContent={activeDragOverlay}
                >
                  {topLevelSidebarItems.map(item => {
                    if (item.item_type === 'group') {
                      const group = tabGroups.find(g => g.id === item.item_id);
                      if (!group) return null;
                      return renderSidebarGroup(group, item.id);
                    }
                    if (item.item_type === 'combo') {
                      const combo = comboSubscriptions.find(c => c.id === item.item_id);
                      if (!combo) return null;
                      return (
                        <SortableItem key={item.id} id={item.id}>
                          {renderSidebarComboItem(combo)}
                        </SortableItem>
                      );
                    }
                    if (item.item_type === 'graph_tab') {
                      const tab = graphTabs.find(t => t.id === item.item_id);
                      if (!tab || tab.group_id) return null;
                      return (
                        <SortableItem key={item.id} id={item.id}>
                          {renderSidebarGraphItem(tab)}
                        </SortableItem>
                      );
                    }
                    return null;
                  })}
                </SidebarDndContext>
              ) : (
                // Fallback: sidebar order not loaded, render without DnD
                [
                  ...comboSubscriptions.map(c => ({ item_type: 'combo', item_id: c.id, _key: `cb-${c.id}` })),
                  ...tabGroups.map(g => ({ item_type: 'group', item_id: g.id, _key: `g-${g.id}` })),
                  ...graphTabs.filter(t => !t.group_id && tabInActiveCommunity(t)).map(t => ({ item_type: 'graph_tab', item_id: t.id, _key: `gt-${t.id}` })),
                ].map(item => {
                  if (item.item_type === 'combo') return renderSidebarComboItem(comboSubscriptions.find(c => c.id === item.item_id));
                  if (item.item_type === 'group') return renderSidebarGroup(tabGroups.find(g => g.id === item.item_id));
                  if (item.item_type === 'graph_tab') return renderSidebarGraphItem(graphTabs.find(t => t.id === item.item_id));
                  return null;
                })
              )}

              {/* New graph tab button */}
              <button
                style={styles.sidebarNewTabButton}
                onClick={() => { closeContentOverlays(); handleCreateGraphTab(); }}
                title="Open a new graph tab"
              >+ New graph</button>
            </div>

            {/* Collapse sidebar button */}
            <div style={styles.sidebarFooter}>
              <button
                onClick={() => setSidebarCollapsed(true)}
                style={styles.sidebarCollapseButton}
                title="Collapse sidebar"
              >« Hide</button>
            </div>
          </nav>
        )}

        {/* Collapsed sidebar toggle */}
        {!isPhone && sidebarCollapsed && (
          <div style={styles.sidebarCollapsedBar}>
            <button
              onClick={() => setSidebarCollapsed(false)}
              style={styles.sidebarExpandButton}
              title="Expand sidebar"
            >»</button>
          </div>
        )}

        {/* ─── Content Area ─── */}
        <div style={styles.contentArea}>
          {/* Phase 71: Communities browse overlay */}
          {communitiesOpen && (
            <CommunitiesBrowse
              communities={communities}
              activeCommunityId={activeCommunityId}
              isGuest={isGuest}
              onSelect={handleSelectCommunity}
              onCreated={handleCommunityCreated}
              onBack={() => setCommunitiesOpen(false)}
              onRequestLogin={handleRequestLogin}
            />
          )}

          {/* Phase 59b: Unified Votes overlay */}
          {!communitiesOpen && votesOpen && (
            <VotesOverlay
              communityId={activeCommunityId}
              onBack={() => setVotesOpen(false)}
              onOpenConceptTab={handleOpenConceptTab}
              onNavigateToLink={(conceptId, path, conceptName, attributeName, scrollToLinkId) => {
                setVotesOpen(false);
                handleOpenConceptTab(conceptId, path, conceptName, attributeName, undefined, 'children', scrollToLinkId);
              }}
            />
          )}

          {/* Phase 72d: graph-view overlay */}
          {!communitiesOpen && !votesOpen && graphView && (
            <GraphViewOverlay
              communityId={activeCommunityId}
              rootConceptId={graphView.rootConceptId}
              currentConceptId={graphView.currentConceptId}
              currentPath={graphView.currentPath}
              onBack={() => setGraphView(null)}
              onNavigate={handleGraphNavigate}
            />
          )}

          {/* Phase 72e-2: owner feedback inbox overlay */}
          {!communitiesOpen && !votesOpen && !graphView && feedbackInbox && (
            <FeedbackInboxOverlay
              communityId={feedbackInbox}
              onBack={handleCloseInbox}
              onNavigate={handleInboxNavigate}
              onAccepted={handleFeedbackAccepted}
            />
          )}

          {/* Phase 39b: Browse Combos overlay */}
          {!communitiesOpen && !votesOpen && !graphView && !feedbackInbox && comboView && comboView.view === 'list' && (
            <ComboListView
              onBack={() => setComboView(null)}
              isGuest={isGuest}
              onComboClick={(combo) => {
                handleOpenSituationTab(combo.id, combo.name);
              }}
              onRequestLogin={() => {
                setLoginModalTab('login');
                setLoginModalNotice('Log in to open situations');
                setShowLoginModal(true);
              }}
            />
          )}

          {/* Guest deep-link combo view */}
          {!communitiesOpen && !votesOpen && !graphView && !feedbackInbox && !comboView && guestComboId && (
            <div>
              <div style={{ padding: '12px 20px 0', fontFamily: '"EB Garamond", Georgia, serif' }}>
                <span onClick={() => setGuestComboId(null)} style={{ cursor: 'pointer', color: '#888', fontSize: '14px', textDecoration: 'underline' }}>{'\u2190'} Back</span>
              </div>
              <ComboTabContent
                comboId={guestComboId}
                user={user}
                isGuest={true}
                onRequestLogin={handleRequestLogin}
                onOpenConceptTab={handleOpenConceptTab}
              />
            </div>
          )}

          {/* Normal tab content — hidden when overlays are active */}
          {!communitiesOpen && !votesOpen && !graphView && !feedbackInbox && !comboView && !guestComboId && (
            <>
              {/* Combo tab content — render all, hide inactive to preserve state */}
              {!isGuest && comboSubscriptions.map(combo => {
                const isActive = activeTab?.type === 'combo' && activeTab?.id === combo.id;
                return (
                  <div
                    key={`combo-${combo.id}`}
                    style={isActive ? styles.tabPane : styles.tabPaneHidden}
                  >
                    <ComboTabContent
                      comboId={combo.id}
                      user={user}
                      isGuest={isGuest}
                      onRequestLogin={handleRequestLogin}
                      onOpenConceptTab={handleOpenConceptTab}
                      refreshKey={comboRefreshKey}
                    />
                  </div>
                );
              })}
              {/* Render all graph tabs; hide inactive to preserve nav history */}
              {graphTabs.map(tab => {
                const isActive = activeTab?.type === 'graph' && activeTab?.id === tab.id;
                return (
                  <div
                    key={`graph-${tab.id}`}
                    style={isActive ? styles.tabPane : styles.tabPaneHidden}
                  >
                    {tab.tab_type === 'root' && !tab.concept_id ? (
                      <Root
                        graphTabId={tab.id}
                        onNavigate={handleGraphTabNavigate}
                        onOpenConceptTab={handleOpenConceptTab}
                        isGuest={isGuest}
                        onRequestLogin={handleRequestLogin}
                        communityId={activeCommunityId}
                        communityName={activeCommunityName}
                        communityMode={activeCommunity?.mode || 'open'}
                        communityIsOwner={!!activeCommunity?.is_owner}
                        communityIsContributor={!!activeCommunity?.is_contributor}
                        communitySlug={activeCommunity?.slug || null}
                        copiedFromName={activeCommunity?.copied_from_name || null}
                        copiedAt={activeCommunity?.copied_at || null}
                        copiedFromSlug={activeCommunity?.copied_from_slug || null}
                        onCommunityCopied={handleCommunityCopied}
                        onCommunitiesChanged={refreshCommunities}
                        onOpenCommunities={() => setCommunitiesOpen(true)}
                        editMode={editMode}
                        onToggleEditMode={() => setEditMode((v) => !v)}
                        onConceptRenamed={handleConceptRenamed}
                        onFeedbackAccepted={handleFeedbackAccepted}
                        renamedConcept={renamedConcept}
                        onOpenGraph={handleOpenGraph}
                        onOpenVotes={handleOpenVotes}
                        onStructureChanged={reloadGraphTabs}
                        onOpenInbox={handleOpenInbox}
                        inboxRefreshKey={inboxRefreshKey}
                        pendingFeedback={isActive ? pendingFeedback : null}
                        onPendingFeedbackConsumed={() => setPendingFeedback(null)}
                        pendingShowCard={isActive ? pendingShowCard : null}
                        onPendingShowCardConsumed={() => setPendingShowCard(null)}
                        onOpenInPlace={(target, sourceCard) => showCardInPlace(target, { sourceCard })}
                        onOpenQuestionInPlace={(conceptId, path, opts) => openQuestionByRule2(conceptId, path, opts)}
                      />
                    ) : (
                      <Concept
                        graphTabId={tab.id}
                        initialConceptId={tab.concept_id}
                        initialPath={tab.path || []}
                        initialViewMode={tab.view_mode || 'children'}
                        onNavigate={handleGraphTabNavigate}
                        isGuest={isGuest}
                        onOpenConceptTab={handleOpenConceptTab}
                        onRequestLogin={handleRequestLogin}
                        communityName={activeCommunityName}
                        onNavigateToSituation={handleNavigateToSituation}
                        ownedCombos={ownedCombos}
                        onComboEdgeAdded={() => setComboRefreshKey(k => k + 1)}
                        pendingScrollLinkId={isActive ? pendingScrollLinkId : null}
                        onPendingScrollLinkConsumed={() => setPendingScrollLinkId(null)}
                        pendingScrollTunnelLinkId={isActive ? pendingScrollTunnelLinkId : null}
                        onPendingScrollTunnelLinkConsumed={() => setPendingScrollTunnelLinkId(null)}
                        editMode={editMode}
                        onToggleEditMode={() => setEditMode((v) => !v)}
                        onConceptRenamed={handleConceptRenamed}
                        onFeedbackAccepted={handleFeedbackAccepted}
                        renamedConcept={renamedConcept}
                        onOpenGraph={handleOpenGraph}
                        onOpenVotes={handleOpenVotes}
                        onStructureChanged={reloadGraphTabs}
                        onOpenInbox={handleOpenInbox}
                        inboxRefreshKey={inboxRefreshKey}
                        pendingFeedback={isActive ? pendingFeedback : null}
                        onPendingFeedbackConsumed={() => setPendingFeedback(null)}
                        pendingShowCard={isActive ? pendingShowCard : null}
                        onPendingShowCardConsumed={() => setPendingShowCard(null)}
                        onOpenInPlace={(target, sourceCard) => showCardInPlace(target, { sourceCard })}
                        onOpenQuestionInPlace={(conceptId, path, opts) => openQuestionByRule2(conceptId, path, opts)}
                        onOpenBridge={openQuestionFromConceptId}
                        onCloseTab={() => handleCloseGraphTab(tab.id)}
                      />
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>
      </div>
      )}

      {/* Right-click context menu */}
      {contextMenu && (
        <div
          style={{
            ...styles.contextMenu,
            left: contextMenu.x,
            top: contextMenu.y,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Graph tab context menu */}
          {contextMenu.tabType === 'graph' && (
            <>
              <button
                style={styles.contextMenuItem}
                onClick={() => handleContextMenuAction('duplicate')}
              >Duplicate tab</button>
              <button
                style={styles.contextMenuItem}
                onClick={() => handleContextMenuAction('newWindow')}
              >Open in new window</button>
              <div style={styles.contextMenuDivider} />
              {graphTabs.find(t => t.id === contextMenu.tabId)?.group_id ? (
                <button
                  style={styles.contextMenuItem}
                  onClick={() => handleContextMenuAction('removeFromGroup')}
                >Remove from group</button>
              ) : (
                <button
                  style={styles.contextMenuItem}
                  onClick={() => handleContextMenuAction(tabGroups.length > 0 ? 'addToGroup' : 'createGroup')}
                >{tabGroups.length > 0 ? 'Add to group...' : 'Create group with this tab...'}</button>
              )}
              <div style={styles.contextMenuDivider} />
              <button
                style={{ ...styles.contextMenuItem, color: '#555' }}
                onClick={() => handleContextMenuAction('close')}
              >Close tab</button>
            </>
          )}

          {/* Combo tab context menu — unsubscribe + group management */}
          {contextMenu.tabType === 'combo' && (
            <>
              {comboSubscriptions.find(c => c.id === contextMenu.tabId)?.group_id ? (
                <button
                  style={styles.contextMenuItem}
                  onClick={() => handleContextMenuAction('removeFromGroup')}
                >Remove from group</button>
              ) : (
                <button
                  style={styles.contextMenuItem}
                  onClick={() => handleContextMenuAction(tabGroups.length > 0 ? 'addToGroup' : 'createGroup')}
                >{tabGroups.length > 0 ? 'Add to group...' : 'Create group with this tab...'}</button>
              )}
              <div style={styles.contextMenuDivider} />
              <button
                style={{ ...styles.contextMenuItem, color: '#555' }}
                onClick={() => { handleCloseSituationTab(contextMenu.tabId); setContextMenu(null); }}
              >Close situation</button>
            </>
          )}

          {/* Group context menu */}
          {contextMenu.tabType === 'group' && (
            <>
              <button
                style={styles.contextMenuItem}
                onClick={() => handleContextMenuAction('renameGroup')}
              >Rename group</button>
              <div style={styles.contextMenuDivider} />
              <button
                style={{ ...styles.contextMenuItem, color: '#555' }}
                onClick={() => handleContextMenuAction('deleteGroup')}
              >Delete group (keeps tabs)</button>
            </>
          )}
        </div>
      )}

      {/* Phase 28f: Login/Signup Modal */}
      <LoginModal
        isOpen={showLoginModal}
        onClose={() => { setShowLoginModal(false); setPendingOrcidData(null); }}
        initialTab={loginModalTab}
        notice={loginModalNotice}
        pendingOrcidData={pendingOrcidData}
        onClearPendingOrcid={() => setPendingOrcidData(null)}
      />

      {/* Phase 35d: Delete Account Flow */}
      {showDeleteFlow && (
        <DeleteAccountFlow onClose={() => setShowDeleteFlow(false)} />
      )}
    </div>
  );
};

const styles = {
  container: {
    minHeight: '100vh',
    backgroundColor: '#faf9f7',
    display: 'flex',
    flexDirection: 'column',
  },
  header: {
    backgroundColor: 'white',
    borderBottom: '1px solid #eee',
    padding: '10px 20px',
    flexShrink: 0,
    position: 'sticky',
    top: 0,
    zIndex: 100,
  },
  headerContent: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  titleRow: {
    display: 'flex',
    alignItems: 'baseline',
    gap: '12px',
  },
  title: {
    margin: 0,
    fontSize: '22px',
    fontFamily: '"EB Garamond", Georgia, serif',
    fontWeight: '600',
    color: '#333',
    cursor: 'pointer',
  },
  navLink: {
    background: 'none',
    border: 'none',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#999',
    padding: '2px 4px',
  },
  navLinkActive: {
    color: '#333',
    fontWeight: '600',
  },
  userSection: {
    display: 'flex',
    alignItems: 'center',
    gap: '15px',
  },
  username: {
    fontSize: '14px',
    color: '#666',
    fontFamily: '"EB Garamond", Georgia, serif',
    cursor: 'pointer',
  },
  logoutButton: {
    padding: '6px 14px',
    backgroundColor: 'transparent',
    color: '#333',
    border: '1px solid #ccc',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  accountDropdown: {
    position: 'absolute',
    top: '100%',
    right: 0,
    marginTop: '4px',
    backgroundColor: '#faf9f6',
    border: '1px solid #ccc',
    borderRadius: '4px',
    boxShadow: '0 2px 8px rgba(0,0,0,0.1)',
    zIndex: 9999,
    minWidth: '170px',
    overflow: 'hidden',
  },
  accountDropdownItem: {
    display: 'block',
    width: '100%',
    padding: '8px 14px',
    background: 'none',
    border: 'none',
    borderBottom: '1px solid #eee',
    textAlign: 'left',
    cursor: 'pointer',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#333',
  },
  loginButton: {
    padding: '6px 14px',
    backgroundColor: 'transparent',
    color: '#333',
    border: '1px solid #ccc',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  signupButton: {
    padding: '6px 14px',
    backgroundColor: '#333',
    color: 'white',
    border: '1px solid #333',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },

  // ─── Main Layout (Sidebar + Content) ──────────
  mainLayout: {
    flex: 1,
    display: 'flex',
    minHeight: 0,
  },

  // ─── Sidebar ──────────────────────────────────
  sidebar: {
    width: '220px',
    flexShrink: 0,
    backgroundColor: 'white',
    borderRight: '1px solid #e8e6e2',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
  },
  sidebarActions: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: '10px 10px 6px 10px',
  },
  sidebarActionButton: {
    flex: 1,
    padding: '6px 8px',
    backgroundColor: 'transparent',
    color: '#555',
    border: '1px solid #ddd',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '12px',
    fontFamily: '"EB Garamond", Georgia, serif',
    textAlign: 'center',
  },
  sidebarDivider: {
    height: '1px',
    backgroundColor: '#eee',
    margin: '6px 10px',
  },
  sidebarTree: {
    flex: 1,
    overflowY: 'auto',
    overflowX: 'hidden',
    padding: '0 0 8px 0',
  },

  // Sidebar items (shared by corpus, graph, group headers)
  sidebarItem: {
    display: 'flex',
    alignItems: 'center',
    padding: '5px 10px 5px 12px',
    cursor: 'pointer',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#666',
    position: 'relative',
    borderLeft: '3px solid transparent',
    gap: '4px',
  },
  sidebarItemActive: {
    backgroundColor: 'rgba(0, 0, 0, 0.04)',
    color: '#333',
    fontWeight: '600',
    borderLeftColor: '#333',
  },
  sidebarArrow: {
    fontSize: '9px',
    width: '12px',
    textAlign: 'center',
    flexShrink: 0,
    cursor: 'pointer',
    color: '#999',
  },
  sidebarArrowPlaceholder: {
    width: '12px',
    flexShrink: 0,
  },
  sidebarCorpusIcon: {
    fontSize: '12px',
    flexShrink: 0,
  },
  sidebarGraphIcon: {
    fontSize: '11px',
    flexShrink: 0,
    color: '#999',
  },
  sidebarItemLabel: {
    flex: 1,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  sidebarCloseButton: {
    background: 'none',
    border: 'none',
    cursor: 'pointer',
    fontSize: '9px',
    color: '#ccc',
    padding: '2px 4px',
    lineHeight: 1,
    borderRadius: '2px',
    flexShrink: 0,
    opacity: 0.6,
  },
  sidebarGroupHeader: {
    fontWeight: '500',
  },
  sidebarGroupCount: {
    fontSize: '10px',
    color: '#bbb',
    marginLeft: '4px',
    fontWeight: '400',
    flexShrink: 0,
  },
  sidebarRenameInput: {
    flex: 1,
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
    border: '1px solid #ccc',
    borderRadius: '3px',
    padding: '2px 6px',
    outline: 'none',
  },
  sidebarNewTabButton: {
    display: 'block',
    width: '100%',
    padding: '6px 12px 6px 28px',
    border: 'none',
    backgroundColor: 'transparent',
    cursor: 'pointer',
    fontSize: '12px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#bbb',
    textAlign: 'left',
  },
  // DnD drop target highlight (Phase 19c)
  sidebarDropTarget: {
    backgroundColor: 'rgba(232, 217, 160, 0.5)',
    borderRadius: '4px',
  },
  // DnD drag overlay ghost (Phase 19c)
  dragOverlay: {
    backgroundColor: 'white',
    border: '1px solid #ccc',
    borderRadius: '4px',
    padding: '6px 12px',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#444',
    boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
    maxWidth: '200px',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    cursor: 'grabbing',
  },
  sidebarFooter: {
    borderTop: '1px solid #eee',
    padding: '6px 10px',
    flexShrink: 0,
  },
  sidebarCollapseButton: {
    display: 'block',
    width: '100%',
    padding: '4px 8px',
    border: 'none',
    backgroundColor: 'transparent',
    cursor: 'pointer',
    fontSize: '12px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#bbb',
    textAlign: 'center',
  },

  // Collapsed sidebar
  sidebarCollapsedBar: {
    width: '24px',
    flexShrink: 0,
    backgroundColor: 'white',
    borderRight: '1px solid #e8e6e2',
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'center',
    paddingTop: '10px',
  },
  sidebarExpandButton: {
    background: 'none',
    border: 'none',
    cursor: 'pointer',
    fontSize: '14px',
    color: '#bbb',
    padding: '4px 2px',
    lineHeight: 1,
  },

  // ─── Content Area ──────────────────────────────
  contentArea: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    position: 'relative',
  },
  tabPane: {
    display: 'block',
    height: '100%',
  },
  tabPaneHidden: {
    display: 'none',
  },

  // ─── Context Menu ──────────────────────────────
  contextMenu: {
    position: 'fixed',
    backgroundColor: 'white',
    border: '1px solid #ddd',
    borderRadius: '6px',
    boxShadow: '0 4px 12px rgba(0,0,0,0.12)',
    padding: '4px 0',
    zIndex: 9999,
    minWidth: '220px',
  },
  contextMenuItem: {
    display: 'block',
    width: '100%',
    padding: '8px 16px',
    border: 'none',
    backgroundColor: 'transparent',
    cursor: 'pointer',
    fontSize: '13px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#333',
    textAlign: 'left',
  },
  contextMenuDivider: {
    height: '1px',
    backgroundColor: '#eee',
    margin: '4px 0',
  },

  loading: {
    textAlign: 'center',
    padding: '80px',
    fontSize: '16px',
    color: '#666',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  unavailableLinkToast: {
    padding: '10px 20px',
    backgroundColor: '#f5f0ea',
    borderBottom: '1px solid #d4d0c8',
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#555',
    textAlign: 'center',
  },

  // ─── Phone header + menu drawer ────────────────
  menuButton: {
    padding: '8px 14px',
    minHeight: '40px',
    backgroundColor: 'transparent',
    color: '#333',
    border: '1px solid #333',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
    fontWeight: '500',
  },
  // Drawer rows: ≥44px tall overall, with a 44×44 close-button tap target. The row's
  // vertical padding is trimmed so the taller close button doesn't balloon the row.
  sidebarItemPhone: {
    minHeight: '44px',
    paddingTop: '2px',
    paddingBottom: '2px',
    fontSize: '15px',
    boxSizing: 'border-box',
  },
  sidebarCloseButtonPhone: {
    minWidth: '44px',
    minHeight: '44px',
    padding: 0,
    fontSize: '14px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 1,
  },
  drawerBackdrop: {
    position: 'fixed',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
    zIndex: 10060,
  },
  drawer: {
    position: 'fixed',
    top: 0,
    left: 0,
    bottom: 0,
    width: 'min(320px, 86vw)',
    backgroundColor: 'white',
    borderRight: '1px solid #e8e6e2',
    boxShadow: '2px 0 12px rgba(0,0,0,0.15)',
    zIndex: 10061,
    display: 'flex',
    flexDirection: 'column',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    WebkitOverflowScrolling: 'touch',
    outline: 'none',
  },
  drawerHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '12px 16px',
    borderBottom: '1px solid #eee',
    position: 'sticky',
    top: 0,
    backgroundColor: 'white',
    // Above the drawer rows (sidebarItem is position: relative), so scrolled rows
    // don't paint over the sticky Menu / Close bar.
    zIndex: 1,
  },
  drawerTitle: {
    fontSize: '16px',
    fontFamily: '"EB Garamond", Georgia, serif',
    fontWeight: '600',
    color: '#333',
  },
  drawerCloseButton: {
    padding: '8px 14px',
    minHeight: '40px',
    backgroundColor: 'transparent',
    color: '#333',
    border: '1px solid #ccc',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  drawerSection: {
    padding: '8px 0',
    borderBottom: '1px solid #eee',
  },
  drawerCommunitiesButton: {
    display: 'block',
    width: 'calc(100% - 20px)',
    margin: '4px 10px',
    padding: '10px 12px',
    minHeight: '44px',
    boxSizing: 'border-box',
    backgroundColor: 'transparent',
    color: '#333',
    border: '1px solid #ddd',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
    textAlign: 'left',
  },
  drawerNewGraphButton: {
    display: 'block',
    width: '100%',
    padding: '12px 16px',
    minHeight: '44px',
    boxSizing: 'border-box',
    border: 'none',
    background: 'none',
    cursor: 'pointer',
    fontSize: '14px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#777',
    textAlign: 'left',
  },
  drawerNavLink: {
    display: 'block',
    width: '100%',
    padding: '12px 16px',
    minHeight: '44px',
    boxSizing: 'border-box',
    border: 'none',
    background: 'none',
    cursor: 'pointer',
    fontSize: '15px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#666',
    textAlign: 'left',
  },
  drawerNavLinkActive: {
    color: '#333',
    fontWeight: '600',
  },
};

export default AppShell;
