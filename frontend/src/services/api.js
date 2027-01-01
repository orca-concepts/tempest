import axios from 'axios';

const API_BASE_URL = '/api';

// Create axios instance
const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Add token to requests if it exists
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Auth endpoints
export const authAPI = {
  getCurrentUser: () =>
    api.get('/auth/me'),

  // Password login (Phase 40b)
  login: (identifier, password) =>
    api.post('/auth/login', { identifier, password }),

  // Phone OTP for registration (Phase 40b)
  sendCode: (phoneNumber, intent) =>
    api.post('/auth/send-code', { phoneNumber, intent }),

  verifyRegister: (phoneNumber, code, username, email, password, tosAccepted, tosVersion) =>
    api.post('/auth/verify-register', { phoneNumber, code, username, email, password, ageVerified: tosAccepted, tosAccepted, tosVersion }),

  // Forgot password (Phase 40b)
  forgotPasswordSendCode: (phoneNumber) =>
    api.post('/auth/forgot-password/send-code', { phoneNumber }),

  forgotPasswordReset: (phoneNumber, code, newPassword) =>
    api.post('/auth/forgot-password/reset', { phoneNumber, code, newPassword }),

  logoutEverywhere: () =>
    api.post('/auth/logout-everywhere'),

  deleteAccount: () =>
    api.post('/auth/delete-account'),

  // Phase 41a: ORCID OAuth
  getOrcidAuthorizeUrl: () =>
    api.get('/auth/orcid/authorize-url'),

  orcidCallback: (code) =>
    api.post('/auth/orcid/callback', { code }),

  devConnectOrcid: (orcidId) =>
    api.post('/auth/orcid/dev-connect', { orcidId }),

  // Phase 61b: ORCID-first registration + email-based auth
  beginOrcidRegistration: (code, redirectUri) =>
    api.post('/auth/orcid/begin-registration', { code, redirectUri }),

  registerWithOrcid: (data) =>
    api.post('/auth/register-with-orcid', data),

  forgotPassword: (identifier) =>
    api.post('/auth/forgot-password', { identifier }),

  resetPassword: (token, newPassword) =>
    api.post('/auth/reset-password', { token, newPassword }),
};

// Concepts endpoints
export const conceptsAPI = {
  getRootConcepts: (sort, communityId) =>
    api.get('/concepts/root', { params: { sort, communityId } }),

  getConceptWithChildren: (id, path, sort) =>
    api.get(`/concepts/${id}`, { params: { path, sort } }),

  getConceptParents: (id, originPath) =>
    api.get(`/concepts/${id}/parents`, { params: { originPath } }),

  // Minimal public lookup of a concept's community, so a guest deep link can
  // adopt the question's community (see AppShell handleOpenConceptTab).
  getConceptCommunity: (id) =>
    api.get(`/concepts/${id}/community`),

  // Where an old /concept/:id?path= link should actually open now (the path may
  // no longer exist after a move/import). Returns { path, status }. `path` is the
  // link's root-to-parent ids (array or comma string); omitted for a root link.
  getConceptPlacement: (id, path) =>
    api.get(`/concepts/${id}/placement`, {
      params: path && path.length ? { path: Array.isArray(path) ? path.join(',') : path } : {},
    }),

  // Phase 71: cross-community exact-name bridges for a concept
  getConceptBridges: (id) =>
    api.get(`/concepts/${id}/bridges`),

  // Phase 85b: the source questions an AI-written question was "Drawn from".
  getDrawnFrom: (edgeId) =>
    api.get(`/concepts/edges/${edgeId}/drawn-from`),

  // Phase 72d: whole-graph tree for the graph-view overlay. rootConceptId
  // optional (one root's graph vs. the whole community).
  getGraph: (communityId, rootConceptId) =>
    api.get('/concepts/graph', { params: { communityId, ...(rootConceptId ? { rootConceptId } : {}) } }),

  getConceptNames: (ids) =>
    api.get('/concepts/names/batch', { params: { ids } }),

  searchConcepts: (query, parentId, path, attributeId, communityId) =>
    api.get('/concepts/search', { params: { q: query, parentId, path, communityId, ...(attributeId ? { attributeId } : {}) } }),

  getAttributes: () =>
    api.get('/concepts/attributes'),

  getVoteSets: (id, path) =>
    api.get(`/concepts/${id}/votesets`, { params: { path } }),

  getSubtree: (conceptId, path) =>
    api.get(`/concepts/${conceptId}/subtree`, { params: path ? { path } : {} }),

  createRootConcept: (name, attributeId, communityId) =>
    api.post('/concepts/root', { name, attributeId, communityId }),

  createChildConcept: (name, parentId, path) =>
    api.post('/concepts/child', { name, parentId, path }),

  // Copy selected sibling questions' subtrees under another sibling (open mode only)
  nestUnderSibling: ({ parentConceptId, path, selectedEdgeIds, targetEdgeId }) =>
    api.post('/concepts/nest-under-sibling', { parentConceptId, path, selectedEdgeIds, targetEdgeId }),

  // Phase 73: restructuring curated graphs (true moves; dryRun returns a preview).
  groupUnderNewParent: ({ selectedEdgeIds, name, reason, dryRun }) =>
    api.post('/concepts/group-under-new-parent', { selectedEdgeIds, name, reason, dryRun: !!dryRun }),

  moveIntoSibling: ({ selectedEdgeIds, targetEdgeId, reason, dryRun }) =>
    api.post('/concepts/move-into-sibling', { selectedEdgeIds, targetEdgeId, reason, dryRun: !!dryRun }),

  ungroupEdge: (edgeId, dryRun) =>
    api.post(`/concepts/edges/${edgeId}/ungroup`, { dryRun: !!dryRun }),

  // Phase 72c-1: curated edit mode
  renameConcept: (id, name) =>
    api.post(`/concepts/${id}/rename`, { name }),

  softDeleteEdge: (edgeId) =>
    api.post(`/concepts/edges/${edgeId}/delete`),

  // Phase 14a: Batch children for diff modal
  getBatchChildrenForDiff: (panes) =>
    api.post('/concepts/batch-children-for-diff', { panes }),
};

// Phase 71: Communities
export const communitiesAPI = {
  listCommunities: () =>
    api.get('/communities'),

  getCommunityBySlug: (slug) =>
    api.get(`/communities/${slug}`),

  // Phase 79a: the weekly "What changed" digest (guest). `week` is a Monday
  // (YYYY-MM-DD); omit it for the most recent week with changes.
  getCommunityChanges: (slug, week) =>
    api.get(`/communities/${slug}/changes`, week ? { params: { week } } : undefined),

  // Phase 89a: set or remove (empty body) the owner's note for one week (owners; the
  // admin may only remove). Returns { note: { body } | null }.
  saveWeekNote: (communityId, week, body) =>
    api.put(`/communities/${communityId}/changes/note`, { week, body }),

  // Phase 91: take an AI-written sentence away for good (owners and the admin).
  hideSentence: (communityId, sentenceId) =>
    api.post(`/communities/${communityId}/changes/sentences/${sentenceId}/hide`),

  // Phase 89b: the public change download URL (plain link, not axios). `week` omitted
  // downloads every week with changes.
  changesDownloadUrl: (slug, format, week) =>
    `/api/communities/${slug}/changes/download?format=${format}${week ? `&week=${encodeURIComponent(week)}` : ''}`,

  // Phase 72a: mode ('open' | 'curated') chosen at creation.
  createCommunity: (name, description, mode) =>
    api.post('/communities', { name, description, mode }),

  // Rename a curated community (owners only). Slug never changes; description
  // omitted leaves it unchanged.
  renameCommunity: (communityId, name, description) =>
    api.post(`/communities/${communityId}/rename`, description === undefined ? { name } : { name, description }),

  // Phase 75c: copy a community (any logged-in user; curated result). dryRun
  // returns counts only. Phase 84b: optional `differs` (the copy's method.differs).
  copyCommunity: (communityId, { name, description, dryRun, differs }) =>
    api.post(`/communities/${communityId}/copy`, { name, description, dryRun: !!dryRun, differs }),

  // Phase 84b: describe how a curated graph is made (curated owners only). Replaces
  // the whole set; returns { method, methodUpdatedAt }.
  setMethod: (communityId, method) =>
    api.post(`/communities/${communityId}/method`, { method }),

  // Phase 84c: related communities (guests) and hiding one off this page (owners).
  getRelated: (communityId) =>
    api.get(`/communities/${communityId}/related`),
  hideRelated: (communityId, hiddenCommunityId, hidden) =>
    api.post(`/communities/${communityId}/related/hide`, { communityId: hiddenCommunityId, hidden }),

  // Phase 72a: owner management
  addOwner: (communityId, username) =>
    api.post(`/communities/${communityId}/owners/add`, { username }),

  removeOwner: (communityId, userId) =>
    api.post(`/communities/${communityId}/owners/remove`, { userId }),

  // Phase 78b: hand the lead role to another owner (lead only).
  transferLead: (communityId, userId) =>
    api.post(`/communities/${communityId}/owners/transfer-lead`, { userId }),

  // Phase 77: contributor management (owners add/remove; a contributor may leave).
  addContributor: (communityId, username) =>
    api.post(`/communities/${communityId}/contributors/add`, { username }),

  removeContributor: (communityId, userId) =>
    api.post(`/communities/${communityId}/contributors/remove`, { userId }),

  // Phase 74c: import an orca-import/1 file (curated owners only). dryRun previews;
  // removeIds carries the external ids the owner ticked for removal on Confirm.
  importGraph: (communityId, { file, dryRun, removeIds }) =>
    api.post(`/communities/${communityId}/import`, { file, dryRun: !!dryRun, removeIds: removeIds || [] }),

  // Phase 87a: "How this graph is made" — the choices page (guest-readable).
  getHow: (slug) =>
    api.get(`/communities/${slug}/how`),

  // Phase 88: "Threads" — how questions travel through the graph (guest-readable).
  getThreads: (slug) =>
    api.get(`/communities/${slug}/threads`),

  // Phase 87b: an owner changes a changeable choice (one of words / value / reset).
  // It changes nothing in the graph; the extractor reads it from the next run on.
  changeChoice: (communityId, body) =>
    api.post(`/communities/${communityId}/choices/change`, body),
  undoChoice: (communityId, key) =>
    api.post(`/communities/${communityId}/choices/undo`, { key }),
};

// Phase 74b: tags (curated communities only)
export const tagsAPI = {
  getCommunity: (communityId) =>
    api.get(`/tags/community/${communityId}`),

  createGroup: ({ communityId, name, appliesTo, multi, showOnCards, values }) =>
    api.post('/tags/groups', { communityId, name, appliesTo, multi, showOnCards, values }),

  // updates: any of { name, appliesTo, multi, showOnCards, position, confirm,
  // values: { addValues, renameValues, reorderValues } }
  editGroup: (groupId, updates) =>
    api.post(`/tags/groups/${groupId}/edit`, updates),

  deleteGroup: (groupId, dryRun) =>
    api.post(`/tags/groups/${groupId}/delete`, { dryRun: !!dryRun }),

  deleteValue: (valueId, dryRun) =>
    api.post(`/tags/values/${valueId}/delete`, { dryRun: !!dryRun }),

  setEdgeTags: (edgeId, groupId, valueIds) =>
    api.post(`/tags/edges/${edgeId}/set`, { groupId, valueIds }),

  setLinkTags: (linkId, groupId, valueIds) =>
    api.post(`/tags/links/${linkId}/set`, { groupId, valueIds }),
};

// Phase 75b: raised-by links (curated communities only).
export const raisedByAPI = {
  // Replace a question's raised-by list. items: [{ url, title? }].
  setEdge: (edgeId, items) =>
    api.post(`/raised-by/edges/${edgeId}/set`, { items }),

  // Papers already in the community for the owner picker.
  getPapers: (communityId, q) =>
    api.get('/raised-by/papers', { params: { communityId, q: q || '' } }),
};

// Phase 72e-1: reader feedback (curated communities)
export const feedbackAPI = {
  getForEdge: (edgeId) =>
    api.get(`/feedback/edge/${edgeId}`),

  create: ({ edgeId, kind, targetLinkId, targetEdgeId, proposal, comment }) =>
    api.post('/feedback', { edgeId, kind, targetLinkId, targetEdgeId, proposal, comment }),

  // Phase 72e-2: new_child (branch) suggestion. edgeId null + communityId → the
  // community root list. nodes is a nested [{ name, answer?, children: [...] }].
  createNewChild: ({ edgeId, communityId, nodes, comment }) =>
    api.post('/feedback', { kind: 'new_child', edgeId: edgeId ?? null, communityId, nodes, comment }),

  // Phase 72e-2: a page's branch suggestions (parentEdgeId omitted = root list).
  getPage: (communityId, parentEdgeId) =>
    api.get('/feedback/page', { params: { communityId, ...(parentEdgeId != null ? { parentEdgeId } : {}) } }),

  // Phase 87a: the discussion of one choice (guest-readable), and posting a comment on it.
  getChoice: (communityId, key) =>
    api.get('/feedback/choice', { params: { communityId, key } }),
  createChoiceComment: ({ communityId, choiceKey, comment }) =>
    api.post('/feedback', { communityId, choiceKey, kind: 'general', comment }),

  // Phase 72e-2: owner inbox (all kinds). status optional filter.
  getInbox: (communityId, status) =>
    api.get('/feedback/inbox', { params: { communityId, ...(status ? { status } : {}) } }),

  // Phase 77: contributions (questions + answers by contributors; owners only).
  getContributions: (communityId) =>
    api.get('/feedback/contributions', { params: { communityId } }),

  edit: (id, updates) =>
    api.post(`/feedback/${id}/edit`, updates),

  remove: (id) =>
    api.post(`/feedback/${id}/delete`),

  vote: (id) =>
    api.post(`/feedback/${id}/vote`),

  setStatus: (id, status, reply) =>
    api.post(`/feedback/${id}/status`, { status, ...(reply ? { reply } : {}) }),

  // Phase 86a/86b: accept a suggestion. seen = the "Now" values the owner saw (edit
  // kinds); filled = the date/venue/title the owner supplied for answers an add needs
  // (keyed by nodeId, or "answer" for a paper); affirmed required for a new address;
  // reply optional.
  accept: (id, { seen, filled, affirmed, reply }) =>
    api.post(`/feedback/${id}/accept`, { ...(seen ? { seen } : {}), ...(filled ? { filled } : {}), ...(affirmed ? { affirmed } : {}), ...(reply ? { reply } : {}) }),

  hide: (id, hidden) =>
    api.post(`/feedback/${id}/hide`, { hidden }),

  addReply: (id, body) =>
    api.post(`/feedback/${id}/replies`, { body }),

  editReply: (replyId, body) =>
    api.post(`/feedback/replies/${replyId}/edit`, { body }),

  removeReply: (replyId) =>
    api.post(`/feedback/replies/${replyId}/delete`),

  hideReply: (replyId, hidden) =>
    api.post(`/feedback/replies/${replyId}/hide`, { hidden }),
};

// Votes endpoints
export const votesAPI = {
  // Phase 59b: Unified votes endpoint. Phase 71: optionally community-scoped.
  getAllVotes: (communityId) =>
    api.get('/votes/me/all', { params: { communityId } }),

  // Get user's saved edges (for Saved Page) — optionally filtered by tabId
  getUserSaves: (tabId) =>
    api.get('/votes/saved', { params: tabId ? { tabId } : {} }),

  // Saved Tabs
  getUserTabs: () =>
    api.get('/votes/tabs'),

  createTab: (name) =>
    api.post('/votes/tabs/create', { name }),

  renameTab: (tabId, name) =>
    api.post('/votes/tabs/rename', { tabId, name }),

  deleteTab: (tabId) =>
    api.post('/votes/tabs/delete', { tabId }),

  // Graph Tabs (Phase 5c — persistent in-app navigation tabs)
  getGraphTabs: () =>
    api.get('/votes/graph-tabs'),

  createGraphTab: (tabType, conceptId, path, viewMode, label) =>
    api.post('/votes/graph-tabs/create', { tabType, conceptId, path, viewMode, label }),

  updateGraphTab: (tabId, updates) =>
    api.post('/votes/graph-tabs/update', { tabId, ...updates }),

  closeGraphTab: (tabId) =>
    api.post('/votes/graph-tabs/close', { tabId }),

  // Tab Groups (Phase 5d)
  getTabGroups: () =>
    api.get('/votes/tab-groups'),

  createTabGroup: (name) =>
    api.post('/votes/tab-groups/create', { name }),

  renameTabGroup: (groupId, name) =>
    api.post('/votes/tab-groups/rename', { groupId, name }),

  deleteTabGroup: (groupId) =>
    api.post('/votes/tab-groups/delete', { groupId }),

  toggleTabGroup: (groupId, isExpanded) =>
    api.post('/votes/tab-groups/toggle', { groupId, isExpanded }),

  addTabToGroup: (tabType, tabId, groupId) =>
    api.post('/votes/tab-groups/add-tab', { tabType, tabId, groupId }),

  removeTabFromGroup: (tabType, tabId) =>
    api.post('/votes/tab-groups/remove-tab', { tabType, tabId }),

  // Saved Tree Order (Phase 5e) — LEGACY, used by old saved tabs
  getTreeOrder: (tabId) =>
    api.get('/votes/tree-order', { params: { tabId } }),

  updateTreeOrder: (tabId, order) =>
    api.post('/votes/tree-order/update', { tabId, order }),

  // path is an array of concept IDs from root to the concept being saved
  addVote: (edgeId, path) =>
    api.post('/votes/add', { edgeId, path: path || [] }),

  removeVote: (edgeId) =>
    api.post('/votes/remove', { edgeId }),

  // Remove a save from a specific tab only (keeps vote if linked to other tabs)
  removeVoteFromTab: (edgeId, tabId) =>
    api.post('/votes/remove-from-tab', { edgeId, tabId }),

  // Swap votes (replace votes)
  getSwapVotes: (edgeId) =>
    api.get(`/votes/swap/${edgeId}`),

  addSwapVote: (edgeId, replacementEdgeId) =>
    api.post('/votes/swap/add', { edgeId, replacementEdgeId }),

  removeSwapVote: (edgeId, replacementEdgeId) =>
    api.post('/votes/swap/remove', { edgeId, replacementEdgeId }),

  // Sidebar Items (Phase 19b)
  getSidebarItems: () =>
    api.get('/votes/sidebar-items'),

  reorderSidebarItems: (items) =>
    api.post('/votes/sidebar-items/reorder', { items }),

  // Web Links (Phase 6)
  getWebLinks: (edgeId, sort) =>
    api.get(`/votes/web-links/${edgeId}`, { params: sort ? { sort } : {} }),

  getWebLinksByUrl: (url) =>
    api.get('/votes/web-links/by-url', { params: { url } }),

  addWebLink: (edgeId, url, title, comment, publishedOn, publisher) =>
    api.post('/votes/web-links/add', { edgeId, url, title: title || undefined, comment: comment || undefined, publishedOn: publishedOn || undefined, publisher: publisher || undefined }),

  copyWebLink: (sourceLinkId, destEdgeId) =>
    api.post('/votes/web-links/copy', { sourceLinkId, destEdgeId }),

  // One vote per user per link, in every view.
  upvoteWebLink: (linkId) =>
    api.post('/votes/web-links/upvote', { linkId }),

  removeWebLinkVote: (linkId) =>
    api.post('/votes/web-links/unvote', { linkId }),

  removeWebLink: (linkId) =>
    api.post('/votes/web-links/remove', { linkId }),

  // Phase 72c-1: edit an answer (curated owners only). Pass only changed fields.
  editWebLink: (linkId, updates) =>
    api.post(`/votes/web-links/${linkId}/edit`, updates),

  previewTitle: (url) =>
    api.get('/votes/web-links/preview-title', { params: { url } }),

  addConceptLinkAddendum: (linkId, body) =>
    api.post(`/votes/web-links/${linkId}/addenda`, { body }),

  getMyLinkVotes: () =>
    api.get('/votes/web-links/votes/me'),

  getWebLinkLocation: (linkId) =>
    api.get(`/votes/web-links/${linkId}/location`),

  // Phase 83b: the other questions this paper answers in the community.
  getSamePaper: (linkId) =>
    api.get(`/votes/web-links/${linkId}/same-paper`),

  // Phase 85b: the other questions a named work's paper answers.
  getNamedWorkQuestions: (namedId) =>
    api.get(`/votes/web-links/named/${namedId}/questions`),

  // Phase 85b: the answers at the other end of bears_on links (direction =
  // 'later' for later work on an earlier answer, 'earlier' for the reverse).
  getBearsOn: (linkId, direction) =>
    api.get(`/votes/web-links/${linkId}/bears-on`, { params: { direction } }),
};

// Moderation endpoints (Phase 16a)
export const moderationAPI = {
  // Flag an edge as spam/vandalism (hides after 10 flags)
  flagEdge: (edgeId, reason = 'spam') =>
    api.post('/moderation/flag', { edgeId, reason }),

  // Remove the current user's flag from an edge
  unflagEdge: (edgeId) =>
    api.post('/moderation/unflag', { edgeId }),

  // Get hidden children for a parent in context
  getHiddenChildren: (parentId, path = []) =>
    api.get(`/moderation/hidden/${parentId}`, { params: { path: path.join(',') } }),

  // Vote to hide or show a hidden concept
  voteModerationHide: (edgeId, voteType) =>
    api.post('/moderation/vote', { edgeId, voteType }),

  // Remove a moderation vote
  removeModerationVote: (edgeId) =>
    api.post('/moderation/vote/remove', { edgeId }),

  // Add a moderation comment
  addModerationComment: (edgeId, body) =>
    api.post('/moderation/comment', { edgeId, body }),

  // Get moderation comments for an edge
  getModerationComments: (edgeId) =>
    api.get(`/moderation/comments/${edgeId}`),

  // Admin: unhide an edge
  unhideEdge: (edgeId) =>
    api.post('/moderation/unhide', { edgeId }),
};

// Phase 30g: Informational page comments
export const pagesAPI = {
  getComments: (slug) =>
    api.get(`/pages/${slug}/comments`),

  addComment: (slug, body, parentCommentId) =>
    api.post(`/pages/${slug}/comments`, { body, ...(parentCommentId ? { parentCommentId } : {}) }),

  toggleCommentVote: (commentId) =>
    api.post(`/pages/comments/${commentId}/vote`),
};

// Phase 39a: Combos
export const combosAPI = {
  listCombos: (search, sort, filter) =>
    api.get('/combos', { params: { search, sort, filter } }),

  getCombo: (id) =>
    api.get(`/combos/${id}`),

  getComboLinks: (id, sort) =>
    api.get(`/combos/${id}/links`, { params: sort ? { sort } : {} }),

  createCombo: (name, description) =>
    api.post('/combos/create', { name, description }),

  getMyCombos: () =>
    api.get('/combos/mine'),

  getSubscriptions: () =>
    api.get('/combos/subscriptions'),

  subscribe: (comboId) =>
    api.post('/combos/subscribe', { comboId }),

  unsubscribe: (comboId) =>
    api.post('/combos/unsubscribe', { comboId }),

  vote: (comboId) =>
    api.post(`/combos/${comboId}/vote`),

  addEdge: (comboId, edgeId) =>
    api.post(`/combos/${comboId}/edges/add`, { edgeId }),

  removeEdge: (comboId, edgeId) =>
    api.post(`/combos/${comboId}/edges/remove`, { edgeId }),

  transferOwnership: (comboId, newOwnerId) =>
    api.post(`/combos/${comboId}/transfer-ownership`, { newOwnerId }),

  getCombosByEdge: (edgeId) =>
    api.get(`/combos/by-edge/${edgeId}`),
};

// Phase 43a: Tunnel Links
export const tunnelsAPI = {
  getTunnelLinks: (edgeId, sort = 'votes') =>
    api.get(`/tunnels/${edgeId}?sort=${sort}`),

  createTunnelLink: (originEdgeId, linkedEdgeId, comment) =>
    api.post('/tunnels/create', { originEdgeId, linkedEdgeId, comment: comment || '' }),

  toggleTunnelVote: (tunnelLinkId) =>
    api.post('/tunnels/vote', { tunnelLinkId }),

  addTunnelLinkAddendum: (tunnelLinkId, body) =>
    api.post(`/tunnels/${tunnelLinkId}/addenda`, { body }),

  getTunnelLocation: (tunnelLinkId) =>
    api.get(`/tunnels/${tunnelLinkId}/location`),
};

// Phase 41a: Users endpoints
export const usersAPI = {
  getUserProfile: (userId) =>
    api.get(`/users/${userId}/profile`),
  searchUsers: (query) =>
    api.get(`/users/search?q=${encodeURIComponent(query)}`),
  // Phase 52b+c
  exportMyData: () =>
    api.get('/users/me/export', { responseType: 'blob' }),
  getExportStatus: () =>
    api.get('/users/me/export-status'),
  updateProfile: (updates) =>
    api.patch('/users/me', updates),
  // Phase 80 sign-up fix: resend the email-verification link for the current address.
  sendVerification: () =>
    api.post('/users/me/send-verification'),
};

// Phase 80a: following curated communities / questions for email updates.
export const followsAPI = {
  list: () => api.get('/follows'),
  // status({ communityId }) or status({ edgeId })
  status: ({ communityId, edgeId }) =>
    api.get('/follows/status', { params: communityId != null ? { communityId } : { edgeId } }),
  // save({ communityId | edgeId, frequency })
  save: (body) => api.post('/follows', body),
  remove: (id) => api.post(`/follows/${id}/remove`),
  removeAll: () => api.post('/follows/remove-all'),
};

export const legalAPI = {
  submitInfringement: (data) =>
    api.post('/legal/infringement', data),
  submitCounterNotice: (data) =>
    api.post('/legal/counter-notice', data),
};

export const adminAPI = {
  getNotices: () =>
    api.get('/admin/legal/notices'),
  getCounterNotices: () =>
    api.get('/admin/legal/counter-notices'),
  getRemovals: () =>
    api.get('/admin/legal/removals'),
  legalRemove: (data) =>
    api.post('/admin/legal-removal', data),
  markNotified: (removalId) =>
    api.post(`/admin/legal/removals/${removalId}/mark-notified`),
  restoreRemoval: (removalId) =>
    api.post(`/admin/legal/removals/${removalId}/restore`),
  getRepeatInfringers: () =>
    api.get('/admin/legal/repeat-infringers'),
  clearStrike: (strikeId, reason) =>
    api.post(`/admin/legal/strikes/${strikeId}/clear`, { reason }),
  searchHistory: (data) =>
    api.post('/admin/legal/history/search', data),
  eraseHistory: (data) =>
    api.post('/admin/legal/history/erase', data),
};

export default api;
