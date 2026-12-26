// Phase 78b scripted API tests — lead owner.
// Runs against a backend on PORT 5080 and the shared dev database. Builds throwaway
// curated + open communities and users, exercises every lead rule and error code
// (removeOwner + transfer-lead), owner/lead/contributor/reader/guest permissions,
// two simultaneous transfers (exactly one lead survives), the delete-account lead
// handoff, and the sole-owner block. Cleans everything up. Writes
// test-results-section-78b.md.
//
// Re-run: PORT=5080 node src/server.js   then   node phase78b-test.js
require('dotenv').config();
const { Pool } = require('pg');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// Run the real migration (a separate process, its own pool). Used to prove the
// creator backfill does not re-add an owner who left/was removed, and does seed a
// creator when a community has no owner rows. Idempotent, so safe to run mid-test.
function runMigrate() { execSync('node src/config/migrate.js', { cwd: __dirname, stdio: 'ignore' }); }

const BASE = 'http://localhost:5080/api';
const pool = new Pool({
  host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME,
  user: process.env.DB_USER, password: process.env.DB_PASSWORD,
});

const results = [];
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; results.push(`- [x] ${name}`); }
  else { failed++; results.push(`- [ ] FAIL: ${name}${detail ? ' — ' + detail : ''}`); console.error('FAIL:', name, detail || ''); }
}
async function api(method, p, token, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null; try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}

const created = { communities: [], users: [] };
let ctr = 0;
async function mkCommunity(name, mode) {
  const uniq = Date.now() + '-' + (ctr++) + '-' + Math.floor(Math.random() * 1e6);
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, NULL) RETURNING id, slug`,
    [`${name} ${uniq}`, 'p78b-' + uniq, mode]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0];
}
// A community with a real created_by (for the creator-backfill checks).
async function mkCommunityWithCreator(name, mode, creatorId) {
  const uniq = Date.now() + '-' + (ctr++) + '-' + Math.floor(Math.random() * 1e6);
  const r = await pool.query(
    `INSERT INTO communities (name, slug, mode, created_by) VALUES ($1, $2, $3, $4) RETURNING id, slug`,
    [`${name} ${uniq}`, 'p78b-' + uniq, mode, creatorId]
  );
  created.communities.push(r.rows[0].id);
  return r.rows[0];
}
async function mkUser(username) {
  const u = username + Date.now() + (ctr++);
  const r = await pool.query(
    `INSERT INTO users (username, email, password_hash, orcid_id) VALUES ($1, $2, 'x', $3) RETURNING id, username`,
    [u, u + '@test.local', '0000-0000-0000-' + String(Math.floor(1000 + Math.random() * 8999))]
  );
  created.users.push(r.rows[0].id);
  return r.rows[0];
}
function tokenFor(userId) { return jwt.sign({ userId }, process.env.JWT_SECRET); }
// First owner inserted becomes the lead (mirrors production create).
async function addOwner(cid, uid) {
  await pool.query(
    `INSERT INTO community_owners (community_id, user_id, is_lead)
     VALUES ($1, $2, NOT EXISTS (SELECT 1 FROM community_owners WHERE community_id = $1 AND is_lead))
     ON CONFLICT DO NOTHING`, [cid, uid]);
}
const leadOf = async (cid) => (await pool.query('SELECT user_id FROM community_owners WHERE community_id=$1 AND is_lead', [cid])).rows.map(r => r.user_id);
const ownerRows = async (cid) => (await pool.query('SELECT user_id, is_lead FROM community_owners WHERE community_id=$1 ORDER BY user_id', [cid])).rows;

(async () => {
  try {
    const lead = await mkUser('p78b_lead');
    const o2 = await mkUser('p78b_o2');
    const o3 = await mkUser('p78b_o3');
    const reader = await mkUser('p78b_reader');
    const tLead = tokenFor(lead.id), tO2 = tokenFor(o2.id), tO3 = tokenFor(o3.id), tReader = tokenFor(reader.id);

    // ── createCommunity: the creator is the lead (both modes). ──
    for (const mode of ['open', 'curated']) {
      const r = await api('POST', '/communities', tLead, { name: 'P78b Create ' + mode + ' ' + (ctr++), mode });
      const cid = r.data?.community?.id;
      if (cid) created.communities.push(cid);
      const leads = await leadOf(cid);
      check(`createCommunity (${mode}) makes the creator the lead`, r.status === 201 && leads.length === 1 && leads[0] === lead.id, `status ${r.status} leads ${JSON.stringify(leads)}`);
    }

    // ── copyCommunity: the copier is the lead. ──
    {
      const src = await mkCommunity('P78b CopySrc', 'curated');
      await addOwner(src.id, lead.id);
      const r = await api('POST', `/communities/${src.id}/copy`, tO2, { name: 'P78b Copy ' + (ctr++), dryRun: false });
      const cid = r.data?.community?.id;
      if (cid) created.communities.push(cid);
      const leads = await leadOf(cid);
      check('copyCommunity makes the copier the lead', r.status === 201 && leads.length === 1 && leads[0] === o2.id, `status ${r.status} leads ${JSON.stringify(leads)}`);
    }

    // ── Roster carries isLead (owner view), exactly one lead. ──
    {
      const c = await mkCommunity('P78b Roster', 'curated');
      await addOwner(c.id, lead.id); await addOwner(c.id, o2.id);
      const r = await api('GET', `/communities/${c.slug}`, tLead);
      const owners = r.data?.community?.owners || [];
      const leads = owners.filter(o => o.isLead);
      check('slug roster carries isLead, exactly one lead = the creator', owners.length === 2 && leads.length === 1 && leads[0].userId === lead.id, JSON.stringify(owners.map(o => ({ u: o.userId, l: o.isLead }))));
    }

    // ── Lead rules in BOTH modes (transfer-lead + removeOwner). ──
    for (const mode of ['open', 'curated']) {
      // transfer-lead rules on a fresh community with lead + o2 + o3.
      const t = await mkCommunity('P78b Transfer ' + mode, mode);
      await addOwner(t.id, lead.id); await addOwner(t.id, o2.id); await addOwner(t.id, o3.id);

      let r = await api('POST', `/communities/${t.id}/owners/transfer-lead`, tO2, { userId: o3.id });
      check(`[${mode}] transfer-lead by non-lead owner → 403 lead_only`, r.status === 403 && r.data?.code === 'lead_only', `${r.status} ${r.data?.code}`);
      r = await api('POST', `/communities/${t.id}/owners/transfer-lead`, tReader, { userId: o3.id });
      check(`[${mode}] transfer-lead by non-owner → 403 owner_only`, r.status === 403 && r.data?.code === 'owner_only', `${r.status} ${r.data?.code}`);
      r = await api('POST', `/communities/${t.id}/owners/transfer-lead`, null, { userId: o3.id });
      check(`[${mode}] transfer-lead by guest → 401`, r.status === 401, `${r.status}`);
      r = await api('POST', `/communities/${t.id}/owners/transfer-lead`, tLead, { userId: reader.id });
      check(`[${mode}] transfer-lead to a non-owner → 404 not_owner`, r.status === 404 && r.data?.code === 'not_owner', `${r.status} ${r.data?.code}`);
      r = await api('POST', `/communities/${t.id}/owners/transfer-lead`, tLead, { userId: lead.id });
      check(`[${mode}] transfer-lead to the current lead → 400 already_lead`, r.status === 400 && r.data?.code === 'already_lead', `${r.status} ${r.data?.code}`);
      r = await api('POST', `/communities/${t.id}/owners/transfer-lead`, tLead, {});
      check(`[${mode}] transfer-lead with no userId → 400`, r.status === 400, `${r.status}`);
      r = await api('POST', `/communities/999999999/owners/transfer-lead`, tLead, { userId: o2.id });
      check(`[${mode}] transfer-lead on a missing community → 404`, r.status === 404, `${r.status}`);

      // Success: lead → o2; lead flag moves.
      r = await api('POST', `/communities/${t.id}/owners/transfer-lead`, tLead, { userId: o2.id });
      let leads = await leadOf(t.id);
      check(`[${mode}] lead transfers to another owner → 200, lead moves`, r.status === 200 && leads.length === 1 && leads[0] === o2.id, `${r.status} leads ${JSON.stringify(leads)}`);
      // Transfer back so the rest of the block has `lead` as the lead again.
      await api('POST', `/communities/${t.id}/owners/transfer-lead`, tO2, { userId: lead.id });

      // removeOwner rules.
      r = await api('POST', `/communities/${t.id}/owners/remove`, tReader, { userId: o2.id });
      check(`[${mode}] removeOwner by non-owner → 403 owner_only`, r.status === 403 && r.data?.code === 'owner_only', `${r.status} ${r.data?.code}`);
      r = await api('POST', `/communities/${t.id}/owners/remove`, null, { userId: o2.id });
      check(`[${mode}] removeOwner by guest → 401`, r.status === 401, `${r.status}`);
      r = await api('POST', `/communities/${t.id}/owners/remove`, tO2, { userId: o3.id });
      check(`[${mode}] non-lead owner removing ANOTHER owner → 403 lead_only`, r.status === 403 && r.data?.code === 'lead_only', `${r.status} ${r.data?.code}`);
      r = await api('POST', `/communities/${t.id}/owners/remove`, tLead, { userId: lead.id });
      check(`[${mode}] lead removing self while others remain → 409 lead_must_transfer`, r.status === 409 && r.data?.code === 'lead_must_transfer', `${r.status} ${r.data?.code}`);
      r = await api('POST', `/communities/${t.id}/owners/remove`, tLead, { userId: reader.id });
      check(`[${mode}] removeOwner of a non-owner → 404`, r.status === 404, `${r.status}`);
      r = await api('POST', `/communities/${t.id}/owners/remove`, tLead, {});
      check(`[${mode}] removeOwner with no userId → 400`, r.status === 400, `${r.status}`);

      // Non-lead owner removes THEMSELVES (allowed).
      r = await api('POST', `/communities/${t.id}/owners/remove`, tO2, { userId: o2.id });
      check(`[${mode}] non-lead owner removes themselves → 200`, r.status === 200, `${r.status} ${r.data?.code || ''}`);
      // Lead removes another owner (o3) → 200.
      r = await api('POST', `/communities/${t.id}/owners/remove`, tLead, { userId: o3.id });
      check(`[${mode}] lead removes another owner → 200`, r.status === 200, `${r.status} ${r.data?.code || ''}`);
      // Now lead is the only owner → removing self is blocked by last_owner FIRST.
      r = await api('POST', `/communities/${t.id}/owners/remove`, tLead, { userId: lead.id });
      check(`[${mode}] last owner (the lead) removing self → 400 last_owner (checked first)`, r.status === 400 && r.data?.code === 'last_owner', `${r.status} ${r.data?.code}`);
    }

    // ── Two simultaneous transfers leave exactly one lead. ──
    {
      const c = await mkCommunity('P78b Concurrent', 'open');
      await addOwner(c.id, lead.id); await addOwner(c.id, o2.id); await addOwner(c.id, o3.id);
      const [r1, r2] = await Promise.all([
        api('POST', `/communities/${c.id}/owners/transfer-lead`, tLead, { userId: o2.id }),
        api('POST', `/communities/${c.id}/owners/transfer-lead`, tLead, { userId: o3.id }),
      ]);
      const leads = await leadOf(c.id);
      const okCount = [r1, r2].filter(x => x.status === 200).length;
      check('two simultaneous transfers leave exactly one lead', leads.length === 1, `leads ${JSON.stringify(leads)}`);
      check('of two simultaneous transfers exactly one succeeds', okCount === 1, `ok ${okCount} statuses ${r1.status}/${r2.status}`);
    }

    // ── Deleting a lead's account passes the role to the earliest remaining owner. ──
    {
      const victim = await mkUser('p78b_victim');
      const keeper = await mkUser('p78b_keeper');
      const c = await mkCommunity('P78b DelHandoff', 'open');
      await addOwner(c.id, victim.id);  // victim is the lead (first)
      await addOwner(c.id, keeper.id);  // keeper is a non-lead owner
      const before = await leadOf(c.id);
      const r = await api('POST', '/auth/delete-account', tokenFor(victim.id), {});
      const after = await ownerRows(c.id);
      const leads = after.filter(o => o.is_lead);
      check('deleting a lead hands the role to the remaining owner', r.status === 200 && before[0] === victim.id && after.length === 1 && after[0].user_id === keeper.id && leads.length === 1 && leads[0].user_id === keeper.id, `status ${r.status} after ${JSON.stringify(after)}`);
      // victim user is gone; drop from cleanup list.
      created.users = created.users.filter(u => u !== victim.id);
      const gone = (await pool.query('SELECT 1 FROM users WHERE id=$1', [victim.id])).rows.length === 0;
      check('the deleted lead account is gone', gone, '');
    }

    // ── The sole-owner block (curated) still prevents deleting the last owner. ──
    {
      const soleUser = await mkUser('p78b_sole');
      const c = await mkCommunity('P78b Sole', 'curated');
      await addOwner(c.id, soleUser.id); // sole owner + lead
      const r = await api('POST', '/auth/delete-account', tokenFor(soleUser.id), {});
      const still = (await pool.query('SELECT 1 FROM users WHERE id=$1', [soleUser.id])).rows.length === 1;
      check('sole owner of a curated community cannot delete their account (400)', r.status === 400 && Array.isArray(r.data?.curatedCommunities) && r.data.curatedCommunities.length >= 1, `status ${r.status}`);
      check('the blocked sole-owner account still exists', still, '');
    }

    // ── Creator backfill does not re-add a creator who left (migrate is a no-op). ──
    {
      const creatorA = await mkUser('p78b_creatorA');
      const otherA = await mkUser('p78b_otherA');
      const cA = await mkCommunityWithCreator('P78b MigLeave', 'open', creatorA.id);
      await addOwner(cA.id, creatorA.id); // creator is the lead
      await addOwner(cA.id, otherA.id);
      await api('POST', `/communities/${cA.id}/owners/transfer-lead`, tokenFor(creatorA.id), { userId: otherA.id });
      const rm = await api('POST', `/communities/${cA.id}/owners/remove`, tokenFor(creatorA.id), { userId: creatorA.id });
      runMigrate();
      const rows = await ownerRows(cA.id);
      check('creator who transferred lead + left is NOT re-added by migrate; lead unchanged',
        rm.status === 200 && rows.length === 1 && rows[0].user_id === otherA.id && rows[0].is_lead === true,
        `rm ${rm.status} rows ${JSON.stringify(rows)}`);
    }

    // ── Creator removed by the new lead stays removed across migrate. ──
    {
      const creatorB = await mkUser('p78b_creatorB');
      const otherB = await mkUser('p78b_otherB');
      const cB = await mkCommunityWithCreator('P78b MigRemoved', 'open', creatorB.id);
      await addOwner(cB.id, creatorB.id); // creator is the lead
      await addOwner(cB.id, otherB.id);
      await api('POST', `/communities/${cB.id}/owners/transfer-lead`, tokenFor(creatorB.id), { userId: otherB.id });
      const rm = await api('POST', `/communities/${cB.id}/owners/remove`, tokenFor(otherB.id), { userId: creatorB.id });
      runMigrate();
      const rows = await ownerRows(cB.id);
      check('creator removed by the new lead is NOT re-added by migrate; lead unchanged',
        rm.status === 200 && rows.length === 1 && rows[0].user_id === otherB.id && rows[0].is_lead === true,
        `rm ${rm.status} rows ${JSON.stringify(rows)}`);
    }

    // ── A community with a creator and NO owner rows gets the creator as owner+lead. ──
    {
      const creatorC = await mkUser('p78b_creatorC');
      const cC = await mkCommunityWithCreator('P78b MigSeed', 'open', creatorC.id);
      // deliberately no community_owners rows
      runMigrate();
      const rows = await ownerRows(cC.id);
      check('community with a creator and no owners gets the creator as owner + lead',
        rows.length === 1 && rows[0].user_id === creatorC.id && rows[0].is_lead === true,
        JSON.stringify(rows));
    }

  } catch (err) {
    console.error(err);
    check('test harness ran without throwing', false, err.message);
  } finally {
    for (const cid of created.communities) {
      await pool.query('DELETE FROM concepts WHERE community_id=$1', [cid]).catch(() => {});
      await pool.query('DELETE FROM communities WHERE id=$1', [cid]).catch(() => {});
    }
    for (const uid of created.users) await pool.query('DELETE FROM users WHERE id=$1', [uid]).catch(() => {});
    const summary = `# Phase 78b test results\n\n${passed} passed, ${failed} failed.\n\n${results.join('\n')}\n`;
    fs.writeFileSync(path.join(__dirname, 'test-results-section-78b.md'), summary);
    console.log(`\n${passed} passed, ${failed} failed.`);
    await pool.end();
    process.exit(failed === 0 ? 0 : 1);
  }
})();
