// Test-only launcher for the Phase 75c "too_large" (413) check: lowers the copy
// edge cap to 1 so any non-trivial community is refused. Start on its own port.
const communityCopy = require('./src/utils/communityCopy');
communityCopy.config.maxEdges = 1;
require('./src/server');
