// Phase 74b: tags in curated communities. Owners define tag groups with ordered
// values; readers see them and filter/sort. Tags sit on edges (questions) and
// links (answers). Every write is gated by the communityAccess helpers (curated
// owners only); reads are guest-accessible and return an empty list outside
// curated communities. No tags in open communities, graph view or search.
const pool = require('../config/database');
const communityAccess = require('../utils/communityAccess');
const changeHistory = require('../utils/changeHistory');

const MAX_GROUPS = 20;
const MAX_VALUES = 30;
const NAME_MAX = 60;

const normLabel = (s) => (s == null ? '' : String(s).trim());

// Phase 78a: a tag group's definition as { group, appliesTo, multi, values } (ordered
// value labels), read on the given client so it sees the transaction's state. Used to
// record the before/after of a tag_definitions_changed event — appliesTo and multi are
// included so changing only those is recorded. Returns null if the group is gone.
async function groupDef(client, groupId) {
  const g = (await client.query('SELECT name, applies_to, multi FROM tag_groups WHERE id = $1', [groupId])).rows[0];
  if (!g) return null;
  const vs = (await client.query('SELECT label FROM tag_values WHERE group_id = $1 ORDER BY position, id', [groupId])).rows.map((r) => r.label);
  return { group: g.name, appliesTo: g.applies_to, multi: g.multi, values: vs };
}

// Resolve community (id + mode) for a group id.
async function getCommunityForGroup(groupId) {
  const r = await pool.query(
    `SELECT comm.id, comm.mode, g.id AS group_id
       FROM tag_groups g JOIN communities comm ON comm.id = g.community_id
      WHERE g.id = $1`,
    [groupId]
  );
  return r.rows[0] || null;
}

module.exports = {
  // GET /api/tags/community/:communityId (guest). Groups (ordered) with values
  // (ordered) and per-value usage counts. Open communities: empty list.
  getCommunityTags: async (req, res) => {
    try {
      const cid = parseInt(req.params.communityId, 10);
      if (!cid || isNaN(cid)) return res.status(400).json({ error: 'communityId is required' });

      const commRow = await pool.query('SELECT mode FROM communities WHERE id = $1', [cid]);
      if (commRow.rows.length === 0) return res.status(404).json({ error: 'Community not found' });
      if (commRow.rows[0].mode !== 'curated') return res.json({ groups: [] });

      const result = await pool.query(
        `SELECT g.id AS group_id, g.name, g.applies_to, g.multi, g.show_on_cards, g.position AS group_position,
                v.id AS value_id, v.label AS value_label, v.position AS value_position,
                COALESCE(eq.cnt, 0)::int AS questions,
                COALESCE(la.cnt, 0)::int AS answers
           FROM tag_groups g
           LEFT JOIN tag_values v ON v.group_id = g.id
           LEFT JOIN (SELECT value_id, COUNT(*) AS cnt FROM edge_tags GROUP BY value_id) eq ON eq.value_id = v.id
           LEFT JOIN (SELECT value_id, COUNT(*) AS cnt FROM link_tags GROUP BY value_id) la ON la.value_id = v.id
          WHERE g.community_id = $1
          ORDER BY g.position, g.id, v.position, v.id`,
        [cid]
      );

      const groups = [];
      const byId = new Map();
      for (const row of result.rows) {
        let g = byId.get(row.group_id);
        if (!g) {
          g = {
            id: row.group_id,
            name: row.name,
            appliesTo: row.applies_to,
            multi: row.multi,
            showOnCards: row.show_on_cards,
            position: row.group_position,
            values: [],
          };
          byId.set(row.group_id, g);
          groups.push(g);
        }
        if (row.value_id != null) {
          g.values.push({
            id: row.value_id,
            label: row.value_label,
            position: row.value_position,
            questions: row.questions,
            answers: row.answers,
          });
        }
      }
      res.json({ groups });
    } catch (error) {
      console.error('Error fetching community tags:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/tags/groups (curated owner). Body { communityId, name, appliesTo,
  // multi, showOnCards, values: [label] }.
  createGroup: async (req, res) => {
    const client = await pool.connect();
    try {
      const { communityId, name, appliesTo, multi, showOnCards, values } = req.body;
      const cid = parseInt(communityId, 10);
      if (!cid || isNaN(cid)) return res.status(400).json({ error: 'communityId is required' });

      const commRow = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [cid]);
      const gate = await communityAccess.assertCuratedOwner(commRow.rows[0] || null, req.user.userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      const nm = normLabel(name);
      if (!nm) return res.status(400).json({ error: 'A tag group name is required.', code: 'name_required' });
      if (nm.length > NAME_MAX) return res.status(400).json({ error: `Name must be ${NAME_MAX} characters or fewer.`, code: 'name_too_long' });
      const at = ['question', 'answer', 'both'].includes(appliesTo) ? appliesTo : null;
      if (!at) return res.status(400).json({ error: 'appliesTo must be question, answer, or both.', code: 'invalid_applies_to' });

      // Dedupe input value labels case-insensitively, preserving order.
      const seen = new Set();
      const labels = [];
      for (const raw of (Array.isArray(values) ? values : [])) {
        const l = normLabel(raw);
        if (!l) continue;
        if (l.length > NAME_MAX) return res.status(400).json({ error: `Values must be ${NAME_MAX} characters or fewer.`, code: 'value_too_long' });
        const key = l.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        labels.push(l);
      }
      if (labels.length > MAX_VALUES) return res.status(400).json({ error: `A group may have at most ${MAX_VALUES} values.`, code: 'tag_limit' });

      await client.query('BEGIN');
      const countRow = await client.query('SELECT COUNT(*)::int AS cnt FROM tag_groups WHERE community_id = $1', [cid]);
      if (countRow.rows[0].cnt >= MAX_GROUPS) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: `A community may have at most ${MAX_GROUPS} tag groups.`, code: 'tag_limit' });
      }
      const dup = await client.query('SELECT 1 FROM tag_groups WHERE community_id = $1 AND LOWER(name) = LOWER($2)', [cid, nm]);
      if (dup.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'A tag group with that name already exists.', code: 'name_taken' });
      }
      const posRow = await client.query('SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM tag_groups WHERE community_id = $1', [cid]);
      const groupRow = await client.query(
        `INSERT INTO tag_groups (community_id, name, applies_to, multi, show_on_cards, position, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [cid, nm, at, multi === true, showOnCards !== false, posRow.rows[0].pos, req.user.userId]
      );
      const groupId = groupRow.rows[0].id;
      for (let i = 0; i < labels.length; i++) {
        await client.query('INSERT INTO tag_values (group_id, label, position) VALUES ($1, $2, $3)', [groupId, labels[i], i]);
      }
      // Phase 78a: community-level tag_definitions_changed (concept/edge/path null).
      {
        const rec = changeHistory.startBatch(client, { communityId: cid, userId: req.user.userId, source: 'user', action: 'add_tag_group' });
        rec.add({ kind: 'tag_definitions_changed', before: null, after: { group: nm, appliesTo: at, multi: multi === true, values: labels } });
        await rec.flush();
      }
      await client.query('COMMIT');
      res.status(201).json({ id: groupId });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Error creating tag group:', error);
      res.status(500).json({ error: 'Internal server error' });
    } finally {
      client.release();
    }
  },

  // POST /api/tags/groups/:id/edit (curated owner). Group fields + value edits.
  // Narrowing applies_to or multi true→false removes tags; this needs confirm.
  editGroup: async (req, res) => {
    const client = await pool.connect();
    let began = false;
    try {
      const groupId = parseInt(req.params.id, 10);
      const comm = await getCommunityForGroup(groupId);
      if (!comm) return res.status(404).json({ error: 'Tag group not found' });
      const gate = await communityAccess.assertCuratedOwner({ id: comm.id, mode: comm.mode }, req.user.userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      const { name, appliesTo, multi, showOnCards, position, values, confirm, dryRun } = req.body;

      const cur = (await pool.query('SELECT * FROM tag_groups WHERE id = $1', [groupId])).rows[0];

      // Validate requested scalar changes.
      let newName; let newAppliesTo = cur.applies_to; let newMulti = cur.multi;
      if (name !== undefined) {
        newName = normLabel(name);
        if (!newName) return res.status(400).json({ error: 'A tag group name is required.', code: 'name_required' });
        if (newName.length > NAME_MAX) return res.status(400).json({ error: `Name must be ${NAME_MAX} characters or fewer.`, code: 'name_too_long' });
        const dup = await pool.query('SELECT 1 FROM tag_groups WHERE community_id = $1 AND LOWER(name) = LOWER($2) AND id <> $3', [comm.id, newName, groupId]);
        if (dup.rows.length > 0) return res.status(409).json({ error: 'A tag group with that name already exists.', code: 'name_taken' });
      }
      if (appliesTo !== undefined) {
        if (!['question', 'answer', 'both'].includes(appliesTo)) return res.status(400).json({ error: 'appliesTo must be question, answer, or both.', code: 'invalid_applies_to' });
        newAppliesTo = appliesTo;
      }
      if (multi !== undefined) newMulti = multi === true;

      const includesQuestion = (a) => a === 'question' || a === 'both';
      const includesAnswer = (a) => a === 'answer' || a === 'both';

      // Detect conflicts from narrowing applies_to / multi true→false.
      const dropsQuestion = includesQuestion(cur.applies_to) && !includesQuestion(newAppliesTo);
      const dropsAnswer = includesAnswer(cur.applies_to) && !includesAnswer(newAppliesTo);
      const narrowsMulti = cur.multi === true && newMulti === false;

      let questionsAffected = 0;
      let answersAffected = 0;
      if (dropsQuestion) {
        questionsAffected += (await pool.query(
          `SELECT COUNT(DISTINCT et.edge_id)::int AS cnt FROM edge_tags et
             JOIN tag_values v ON v.id = et.value_id WHERE v.group_id = $1`, [groupId])).rows[0].cnt;
      }
      if (dropsAnswer) {
        answersAffected += (await pool.query(
          `SELECT COUNT(DISTINCT lt.link_id)::int AS cnt FROM link_tags lt
             JOIN tag_values v ON v.id = lt.value_id WHERE v.group_id = $1`, [groupId])).rows[0].cnt;
      }
      if (narrowsMulti) {
        // Items (not already counted via a dropped target) that have >1 value here.
        if (!dropsQuestion) {
          questionsAffected += (await pool.query(
            `SELECT COUNT(*)::int AS cnt FROM (
               SELECT et.edge_id FROM edge_tags et JOIN tag_values v ON v.id = et.value_id
                WHERE v.group_id = $1 GROUP BY et.edge_id HAVING COUNT(*) > 1) s`, [groupId])).rows[0].cnt;
        }
        if (!dropsAnswer) {
          answersAffected += (await pool.query(
            `SELECT COUNT(*)::int AS cnt FROM (
               SELECT lt.link_id FROM link_tags lt JOIN tag_values v ON v.id = lt.value_id
                WHERE v.group_id = $1 GROUP BY lt.link_id HAVING COUNT(*) > 1) s`, [groupId])).rows[0].cnt;
        }
      }

      const hasConflict = (dropsQuestion && questionsAffected > 0) ||
        (dropsAnswer && answersAffected > 0) ||
        (narrowsMulti && (questionsAffected > 0 || answersAffected > 0));

      if (hasConflict && !(confirm === true && dryRun !== true)) {
        return res.status(409).json({ code: 'would_conflict', questionsAffected, answersAffected });
      }

      await client.query('BEGIN'); began = true;

      // Phase 78a (fix #9): capture the group's definition inside the transaction,
      // before any mutation, for the tag_definitions_changed event.
      const beforeDef = await groupDef(client, groupId);

      // Remove tags that the narrowing drops.
      if (dropsQuestion) {
        await client.query(`DELETE FROM edge_tags et USING tag_values v WHERE et.value_id = v.id AND v.group_id = $1`, [groupId]);
      }
      if (dropsAnswer) {
        await client.query(`DELETE FROM link_tags lt USING tag_values v WHERE lt.value_id = v.id AND v.group_id = $1`, [groupId]);
      }
      // multi true→false: keep the lowest-position value per item, drop the rest.
      if (narrowsMulti) {
        if (!dropsQuestion) {
          await client.query(
            `DELETE FROM edge_tags et USING tag_values v
              WHERE et.value_id = v.id AND v.group_id = $1
                AND v.position > (
                  SELECT MIN(v2.position) FROM edge_tags et2 JOIN tag_values v2 ON v2.id = et2.value_id
                   WHERE et2.edge_id = et.edge_id AND v2.group_id = $1)`, [groupId]);
        }
        if (!dropsAnswer) {
          await client.query(
            `DELETE FROM link_tags lt USING tag_values v
              WHERE lt.value_id = v.id AND v.group_id = $1
                AND v.position > (
                  SELECT MIN(v2.position) FROM link_tags lt2 JOIN tag_values v2 ON v2.id = lt2.value_id
                   WHERE lt2.link_id = lt.link_id AND v2.group_id = $1)`, [groupId]);
        }
      }

      // Apply scalar field changes.
      const sets = [];
      const params = [];
      let p = 1;
      if (name !== undefined) { sets.push(`name = $${p++}`); params.push(newName); }
      if (appliesTo !== undefined) { sets.push(`applies_to = $${p++}`); params.push(newAppliesTo); }
      if (multi !== undefined) { sets.push(`multi = $${p++}`); params.push(newMulti); }
      if (showOnCards !== undefined) { sets.push(`show_on_cards = $${p++}`); params.push(showOnCards === true); }
      if (position !== undefined && Number.isInteger(position)) { sets.push(`position = $${p++}`); params.push(position); }
      if (sets.length > 0) {
        params.push(groupId);
        await client.query(`UPDATE tag_groups SET ${sets.join(', ')} WHERE id = $${p}`, params);
      }

      // Value edits.
      if (values && typeof values === 'object') {
        const { addValues, renameValues, reorderValues } = values;
        if (Array.isArray(addValues) && addValues.length > 0) {
          const existing = (await client.query('SELECT label, position FROM tag_values WHERE group_id = $1', [groupId])).rows;
          const existingLower = new Set(existing.map((r) => r.label.toLowerCase()));
          let nextPos = existing.reduce((m, r) => Math.max(m, r.position), -1) + 1;
          let total = existing.length;
          for (const raw of addValues) {
            const l = normLabel(raw);
            if (!l) continue;
            if (l.length > NAME_MAX) { await client.query('ROLLBACK'); return res.status(400).json({ error: `Values must be ${NAME_MAX} characters or fewer.`, code: 'value_too_long' }); }
            if (existingLower.has(l.toLowerCase())) continue;
            if (total >= MAX_VALUES) { await client.query('ROLLBACK'); return res.status(400).json({ error: `A group may have at most ${MAX_VALUES} values.`, code: 'tag_limit' }); }
            existingLower.add(l.toLowerCase());
            await client.query('INSERT INTO tag_values (group_id, label, position) VALUES ($1, $2, $3)', [groupId, l, nextPos++]);
            total++;
          }
        }
        if (Array.isArray(renameValues)) {
          for (const rv of renameValues) {
            const vid = parseInt(rv.id, 10);
            const l = normLabel(rv.label);
            if (!vid || !l) continue;
            if (l.length > NAME_MAX) { await client.query('ROLLBACK'); return res.status(400).json({ error: `Values must be ${NAME_MAX} characters or fewer.`, code: 'value_too_long' }); }
            const clash = await client.query('SELECT 1 FROM tag_values WHERE group_id = $1 AND LOWER(label) = LOWER($2) AND id <> $3', [groupId, l, vid]);
            if (clash.rows.length > 0) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'A value with that label already exists in this group.', code: 'name_taken' }); }
            await client.query('UPDATE tag_values SET label = $1 WHERE id = $2 AND group_id = $3', [l, vid, groupId]);
          }
        }
        if (Array.isArray(reorderValues)) {
          for (let i = 0; i < reorderValues.length; i++) {
            const vid = parseInt(reorderValues[i], 10);
            if (!vid) continue;
            await client.query('UPDATE tag_values SET position = $1 WHERE id = $2 AND group_id = $3', [i, vid, groupId]);
          }
        }
      }

      // Phase 78a: tag_definitions_changed (community-level) when the definition
      // actually changed (name or ordered value labels). A true no-op writes nothing.
      const afterDef = await groupDef(client, groupId);
      if (JSON.stringify(beforeDef) !== JSON.stringify(afterDef)) {
        const rec = changeHistory.startBatch(client, { communityId: comm.id, userId: req.user.userId, source: 'user', action: 'edit_tag_group' });
        rec.add({ kind: 'tag_definitions_changed', before: beforeDef, after: afterDef });
        await rec.flush();
      }

      await client.query('COMMIT'); began = false;
      res.json({ ok: true, questionsAffected, answersAffected });
    } catch (error) {
      if (began) await client.query('ROLLBACK').catch(() => {});
      console.error('Error editing tag group:', error);
      res.status(500).json({ error: 'Internal server error' });
    } finally {
      client.release();
    }
  },

  // POST /api/tags/values/:id/delete (curated owner). Body { dryRun }.
  deleteValue: async (req, res) => {
    try {
      const valueId = parseInt(req.params.id, 10);
      const vRow = await pool.query(
        `SELECT v.id, v.group_id, g.community_id FROM tag_values v JOIN tag_groups g ON g.id = v.group_id WHERE v.id = $1`,
        [valueId]
      );
      if (vRow.rows.length === 0) return res.status(404).json({ error: 'Tag value not found' });
      const commRow = await pool.query('SELECT id, mode FROM communities WHERE id = $1', [vRow.rows[0].community_id]);
      const gate = await communityAccess.assertCuratedOwner(commRow.rows[0] || null, req.user.userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      const questionsAffected = (await pool.query('SELECT COUNT(*)::int AS cnt FROM edge_tags WHERE value_id = $1', [valueId])).rows[0].cnt;
      const answersAffected = (await pool.query('SELECT COUNT(*)::int AS cnt FROM link_tags WHERE value_id = $1', [valueId])).rows[0].cnt;

      if (req.body && req.body.dryRun === true) {
        return res.json({ questionsAffected, answersAffected });
      }

      // Phase 78a: delete + tag_definitions_changed in one transaction.
      const groupId = vRow.rows[0].group_id;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const beforeDef = await groupDef(client, groupId);
        await client.query('DELETE FROM tag_values WHERE id = $1', [valueId]); // CASCADE removes edge_tags/link_tags
        const afterDef = await groupDef(client, groupId);
        const rec = changeHistory.startBatch(client, { communityId: vRow.rows[0].community_id, userId: req.user.userId, source: 'user', action: 'delete_tag_value' });
        rec.add({ kind: 'tag_definitions_changed', before: beforeDef, after: afterDef });
        await rec.flush();
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
      res.json({ questionsAffected, answersAffected });
    } catch (error) {
      console.error('Error deleting tag value:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/tags/groups/:id/delete (curated owner). Body { dryRun }.
  deleteGroup: async (req, res) => {
    try {
      const groupId = parseInt(req.params.id, 10);
      const comm = await getCommunityForGroup(groupId);
      if (!comm) return res.status(404).json({ error: 'Tag group not found' });
      const gate = await communityAccess.assertCuratedOwner({ id: comm.id, mode: comm.mode }, req.user.userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });

      const questionsAffected = (await pool.query(
        `SELECT COUNT(DISTINCT et.edge_id)::int AS cnt FROM edge_tags et
           JOIN tag_values v ON v.id = et.value_id WHERE v.group_id = $1`, [groupId])).rows[0].cnt;
      const answersAffected = (await pool.query(
        `SELECT COUNT(DISTINCT lt.link_id)::int AS cnt FROM link_tags lt
           JOIN tag_values v ON v.id = lt.value_id WHERE v.group_id = $1`, [groupId])).rows[0].cnt;

      if (req.body && req.body.dryRun === true) {
        return res.json({ questionsAffected, answersAffected });
      }

      // Phase 78a: delete + tag_definitions_changed (after = null) in one transaction.
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const beforeDef = await groupDef(client, groupId);
        await client.query('DELETE FROM tag_groups WHERE id = $1', [groupId]); // CASCADE
        const rec = changeHistory.startBatch(client, { communityId: comm.id, userId: req.user.userId, source: 'user', action: 'delete_tag_group' });
        rec.add({ kind: 'tag_definitions_changed', before: beforeDef, after: null });
        await rec.flush();
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
      res.json({ questionsAffected, answersAffected });
    } catch (error) {
      console.error('Error deleting tag group:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },

  // POST /api/tags/edges/:edgeId/set (curated owner). Body { groupId, valueIds }.
  setEdgeTags: async (req, res) => {
    const client = await pool.connect();
    let began = false;
    try {
      const edgeId = parseInt(req.params.edgeId, 10);
      const groupId = parseInt(req.body.groupId, 10);
      const valueIds = Array.isArray(req.body.valueIds) ? req.body.valueIds.map((v) => parseInt(v, 10)).filter(Boolean) : [];
      if (!edgeId || !groupId) return res.status(400).json({ error: 'groupId and edgeId are required' });

      // Phase 77: owners tag anything; contributors tag only questions they added.
      const community = await communityAccess.getCommunityForEdge(edgeId);
      const gate = await communityAccess.assertCuratedEditor(community, req.user.userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });
      if (gate.role === 'contributor' && !(await communityAccess.edgeOwnedBy(edgeId, req.user.userId))) {
        return res.status(403).json({ error: 'You can only tag questions you added.', code: 'not_own' });
      }

      const groupRow = (await pool.query('SELECT id, community_id, applies_to, multi FROM tag_groups WHERE id = $1', [groupId])).rows[0];
      if (!groupRow || groupRow.community_id !== community.id) {
        return res.status(400).json({ error: 'Group, values and edge must be in the same community.', code: 'wrong_community' });
      }
      if (!(groupRow.applies_to === 'question' || groupRow.applies_to === 'both')) {
        return res.status(400).json({ error: 'This tag group does not apply to questions.', code: 'not_applicable' });
      }
      if (!groupRow.multi && valueIds.length > 1) {
        return res.status(400).json({ error: 'This tag group allows only one value.', code: 'single_value' });
      }
      // Every supplied value must belong to this group.
      if (valueIds.length > 0) {
        const valid = await pool.query('SELECT id FROM tag_values WHERE group_id = $1 AND id = ANY($2::int[])', [groupId, valueIds]);
        if (valid.rows.length !== new Set(valueIds).size) {
          return res.status(400).json({ error: 'Group, values and edge must be in the same community.', code: 'wrong_community' });
        }
      }
      const edgeRow = (await pool.query('SELECT deleted_at FROM edges WHERE id = $1', [edgeId])).rows[0];
      if (!edgeRow) return res.status(404).json({ error: 'Edge not found' });
      if (edgeRow.deleted_at) return res.status(409).json({ error: 'This question has been removed.', code: 'edge_deleted' });

      await client.query('BEGIN'); began = true;
      // Phase 78a: full edge tag set (all groups) before and after, for
      // question_tags_changed. A no-op set writes nothing (Rule 4).
      const beforeTags = await changeHistory.tagLabelsForEdge(client, edgeId);
      await client.query(
        `DELETE FROM edge_tags WHERE edge_id = $1 AND value_id IN (SELECT id FROM tag_values WHERE group_id = $2)`,
        [edgeId, groupId]
      );
      for (const vid of new Set(valueIds)) {
        await client.query(
          `INSERT INTO edge_tags (edge_id, value_id, added_by) VALUES ($1, $2, $3)
           ON CONFLICT (edge_id, value_id) DO NOTHING`,
          [edgeId, vid, req.user.userId]
        );
      }
      const afterTags = await changeHistory.tagLabelsForEdge(client, edgeId);
      if (JSON.stringify(beforeTags) !== JSON.stringify(afterTags)) {
        const eRow = (await client.query(
          'SELECT e.graph_path, e.child_id, c.name FROM edges e JOIN concepts c ON c.id = e.child_id WHERE e.id = $1',
          [edgeId]
        )).rows[0];
        const rec = changeHistory.startBatch(client, { communityId: community.id, userId: req.user.userId, source: 'user', action: 'set_question_tags' });
        rec.add({
          kind: 'question_tags_changed', conceptId: eRow.child_id, edgeId,
          path: [...(eRow.graph_path || []), eRow.child_id], questionText: eRow.name,
          before: { tags: beforeTags }, after: { tags: afterTags },
        });
        await rec.flush();
      }
      await client.query('COMMIT'); began = false;
      res.json({ ok: true });
    } catch (error) {
      if (began) await client.query('ROLLBACK').catch(() => {});
      console.error('Error setting edge tags:', error);
      res.status(500).json({ error: 'Internal server error' });
    } finally {
      client.release();
    }
  },

  // POST /api/tags/links/:linkId/set (curated owner). Body { groupId, valueIds }.
  setLinkTags: async (req, res) => {
    const client = await pool.connect();
    let began = false;
    try {
      const linkId = parseInt(req.params.linkId, 10);
      const groupId = parseInt(req.body.groupId, 10);
      const valueIds = Array.isArray(req.body.valueIds) ? req.body.valueIds.map((v) => parseInt(v, 10)).filter(Boolean) : [];
      if (!linkId || !groupId) return res.status(400).json({ error: 'groupId and linkId are required' });

      // Phase 77: owners tag anything; contributors tag only answers they added.
      const community = await communityAccess.getCommunityForLink(linkId);
      const gate = await communityAccess.assertCuratedEditor(community, req.user.userId);
      if (!gate.ok) return res.status(gate.status).json({ error: gate.error, code: gate.code });
      if (gate.role === 'contributor' && !(await communityAccess.linkOwnedBy(linkId, req.user.userId))) {
        return res.status(403).json({ error: 'You can only tag answers you added.', code: 'not_own' });
      }

      const groupRow = (await pool.query('SELECT id, community_id, applies_to, multi FROM tag_groups WHERE id = $1', [groupId])).rows[0];
      if (!groupRow || groupRow.community_id !== community.id) {
        return res.status(400).json({ error: 'Group, values and answer must be in the same community.', code: 'wrong_community' });
      }
      if (!(groupRow.applies_to === 'answer' || groupRow.applies_to === 'both')) {
        return res.status(400).json({ error: 'This tag group does not apply to answers.', code: 'not_applicable' });
      }
      if (!groupRow.multi && valueIds.length > 1) {
        return res.status(400).json({ error: 'This tag group allows only one value.', code: 'single_value' });
      }
      if (valueIds.length > 0) {
        const valid = await pool.query('SELECT id FROM tag_values WHERE group_id = $1 AND id = ANY($2::int[])', [groupId, valueIds]);
        if (valid.rows.length !== new Set(valueIds).size) {
          return res.status(400).json({ error: 'Group, values and answer must be in the same community.', code: 'wrong_community' });
        }
      }
      // The answer's underlying edge must not be soft-deleted.
      const linkRow = (await pool.query(
        `SELECT e.deleted_at FROM concept_links cl JOIN edges e ON e.id = cl.edge_id WHERE cl.id = $1`, [linkId])).rows[0];
      if (!linkRow) return res.status(404).json({ error: 'Answer not found' });
      if (linkRow.deleted_at) return res.status(409).json({ error: 'This question has been removed.', code: 'edge_deleted' });

      await client.query('BEGIN'); began = true;
      // Phase 78a: full answer tag set before and after, for answer_tags_changed.
      const beforeTags = await changeHistory.tagLabelsForLink(client, linkId);
      await client.query(
        `DELETE FROM link_tags WHERE link_id = $1 AND value_id IN (SELECT id FROM tag_values WHERE group_id = $2)`,
        [linkId, groupId]
      );
      for (const vid of new Set(valueIds)) {
        await client.query(
          `INSERT INTO link_tags (link_id, value_id, added_by) VALUES ($1, $2, $3)
           ON CONFLICT (link_id, value_id) DO NOTHING`,
          [linkId, vid, req.user.userId]
        );
      }
      const afterTags = await changeHistory.tagLabelsForLink(client, linkId);
      if (JSON.stringify(beforeTags) !== JSON.stringify(afterTags)) {
        const eRow = (await client.query(
          `SELECT e.id AS edge_id, e.graph_path, e.child_id, c.name
             FROM concept_links cl JOIN edges e ON e.id = cl.edge_id JOIN concepts c ON c.id = e.child_id
            WHERE cl.id = $1`,
          [linkId]
        )).rows[0];
        const rec = changeHistory.startBatch(client, { communityId: community.id, userId: req.user.userId, source: 'user', action: 'set_answer_tags' });
        rec.add({
          kind: 'answer_tags_changed', conceptId: eRow.child_id, edgeId: eRow.edge_id, linkId,
          path: [...(eRow.graph_path || []), eRow.child_id], questionText: eRow.name,
          before: { tags: beforeTags }, after: { tags: afterTags },
        });
        await rec.flush();
      }
      await client.query('COMMIT'); began = false;
      res.json({ ok: true });
    } catch (error) {
      if (began) await client.query('ROLLBACK').catch(() => {});
      console.error('Error setting link tags:', error);
      res.status(500).json({ error: 'Internal server error' });
    } finally {
      client.release();
    }
  },
};
