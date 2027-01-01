// Phase 91: stores the `sentences` of an import file. Called only when the file lists
// them in `provides`; the file is then the whole truth for this source. Writes no change
// event. Which week a sentence belongs to is worked out when the page is read
// (changeSentences.js).
//
// A sentence with the same section, text and questions keeps its row, and with it
// `hidden_at` (an owner removed it) and `basis` (the answers as they were when it came).
// That also holds while a cited question is removed in Orca: otherwise a removed or
// outdated sentence would come back as new once the question is there again.
const { commentHash } = require('./changeSentences');

const keyOf = (section, text, edgeIds) => JSON.stringify([section, text, [...edgeIds].sort((a, b) => a - b)]);

async function storeSentences(client, { sourceId, communityId, data, qEdgeId, aLinkId, counts, lists }) {
  const answersOf = new Map(); // question id in the file → its answers in the file
  for (const a of data.aById.values()) {
    if (!answersOf.has(a.question)) answersOf.set(a.question, []);
    answersOf.get(a.question).push(a);
  }
  // Every cited question's edge, those removed in Orca included.
  const edgeOf = new Map((await client.query(
    `SELECT external_id, edge_id FROM import_map
      WHERE source_id = $1 AND kind = 'question' AND edge_id IS NOT NULL AND external_id = ANY($2::text[])`,
    [sourceId, [...new Set(data.sentences.flatMap((s) => s.questions))]]
  )).rows.map((r) => [r.external_id, r.edge_id]));
  const stored = new Map((await client.query(
    'SELECT id, section, text, edge_ids FROM import_sentences WHERE source_id = $1', [sourceId]
  )).rows.map((r) => [keyOf(r.section, r.text, r.edge_ids), r.id]));

  const keep = { ids: [], positions: [], edges: [] };
  const fresh = [];
  const seen = new Set();
  let count = 0;
  data.sentences.forEach((s, position) => {
    const known = s.questions.every((q) => edgeOf.has(q));
    const edgeIds = known ? [...new Set(s.questions.map((q) => edgeOf.get(q)))] : [];
    const key = known ? keyOf(s.section, s.text, edgeIds) : null;
    if (key && seen.has(key)) return; // the same sentence twice in one file
    if (key) seen.add(key);

    const rowId = key ? stored.get(key) : undefined;
    const answered = s.questions.every((q) => answersOf.has(q));
    const answers = s.questions.flatMap((q) => answersOf.get(q) || []);

    let reason = null;
    if (!s.questions.every((q) => qEdgeId.get(q))) reason = 'a question that the sentence cites is unavailable in Orca';
    else if (!answered) reason = 'a question that the sentence cites has no answer in the file';
    // A new sentence cannot rest on an answer that is not here. (One that is stored keeps
    // its basis, which already says so.)
    else if (!rowId && !answers.every((a) => aLinkId.get(a.id))) reason = 'an answer that the sentence rests on is unavailable in Orca';

    if (reason) {
      counts.linksLeftOut++;
      lists.linksLeftOut.push({ kind: 'sentences', section: s.section, reason });
    } else count++;

    if (rowId) {
      keep.ids.push(rowId);
      keep.positions.push(answered ? position : null);
      keep.edges.push(JSON.stringify(edgeIds));
    } else if (!reason) {
      fresh.push({
        section: s.section, text: s.text, edge_ids: edgeIds, position,
        basis: answers.map((a) => ({ link_id: aLinkId.get(a.id), hash: commentHash(a.comment) })),
      });
    }
  });

  await client.query('DELETE FROM import_sentences WHERE source_id = $1 AND id <> ALL($2::int[])', [sourceId, keep.ids]);
  if (keep.ids.length) {
    await client.query(
      `UPDATE import_sentences s SET position = v.position, edge_ids = v.edge_ids
         FROM (SELECT id, position, ARRAY(SELECT x::int FROM jsonb_array_elements_text(edges::jsonb) WITH ORDINALITY AS t(x, n) ORDER BY n) AS edge_ids
                 FROM unnest($1::int[], $2::int[], $3::text[]) AS u(id, position, edges)) v
        WHERE s.id = v.id AND (s.position IS DISTINCT FROM v.position OR s.edge_ids <> v.edge_ids)`,
      [keep.ids, keep.positions, keep.edges]
    );
  }
  if (fresh.length) {
    await client.query(
      `INSERT INTO import_sentences (community_id, source_id, section, text, edge_ids, basis, position)
       SELECT $1, $2, r.section, r.text, r.edge_ids, r.basis, r.position
         FROM jsonb_to_recordset($3::jsonb) AS r(section text, text text, edge_ids int[], basis jsonb, position int)`,
      [communityId, sourceId, JSON.stringify(fresh)]
    );
  }
  counts.sentences = count;
}

module.exports = { storeSentences };
