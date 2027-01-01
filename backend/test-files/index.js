// The real graph files that the phase tests import (85a to 85e, 86a, 86b, 87a, 87b, 88
// and 90). They are frozen: the tests count what is in them, so never replace them with
// a newer export. Where each part comes from: README.md.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const text = (name) => fs.readFileSync(path.join(__dirname, name));
const unpack = (name) => JSON.parse(zlib.gunzipSync(text(name)).toString('utf8'));

// Each call reads the file again, so a test may change what it gets.
const graphDec20 = () => unpack('graph-2026-12-20.json.gz');
const graphDec28 = () => unpack('graph-2026-12-28.json.gz');

// The graph of December 28 with the chosen new fields.
function withFields({ question = [], answer = [], measured = false, provides }) {
  const file = graphDec28();
  const fields = unpack('new-fields.json.gz');
  file.provides = provides;
  if (measured) file.tag_groups.push(fields.measured);
  for (const q of file.questions) {
    const f = fields.questions[q.id] || {};
    for (const k of question) if (f[k] !== undefined) q[k] = f[k];
    if (measured && f.measured) q.tags = { ...(q.tags || {}), measured: f.measured };
  }
  for (const a of file.answers) {
    const f = fields.answers[a.id] || {};
    for (const k of answer) if (f[k] !== undefined) a[k] = f[k];
  }
  return file;
}

// Every field of Phase 85a, and the tag group "What was measured".
const sample = () => withFields({
  question: ['drawn_from', 'cause', 'approaches'], answer: ['names', 'bears_on', 'code_url'], measured: true,
  provides: ['drawn_from', 'names', 'bears_on', 'code_url', 'approaches'],
});
// The same, and where in the paper each answer comes from (Phase 85e).
const sampleWhere = () => withFields({
  question: ['drawn_from', 'cause', 'approaches'], answer: ['names', 'bears_on', 'code_url', 'where'], measured: true,
  provides: ['drawn_from', 'names', 'bears_on', 'code_url', 'approaches', 'where'],
});
// What the run knew on December 31 without asking a model again.
const existingData = () => withFields({
  question: ['drawn_from', 'approaches'], answer: ['names', 'where'],
  provides: ['drawn_from', 'names', 'approaches', 'where'],
});

// The choices of "How this graph is made": as an owner can change them (87b), and the
// plain ones (87a).
const choicesChangeable = () => JSON.parse(text('orca-choices.json').toString('utf8'));
function choices() {
  const file = choicesChangeable();
  for (const c of file.choices) delete c.change;
  return file;
}
// A graph about the choices themselves: each choice as a question, and this tool's way
// of doing it as the answer, with the same address as in the choices file.
function choicesAsGraph() {
  const { choices: list } = choices();
  const groups = [...new Set(list.map((c) => c.group))];
  return {
    format: 'orca-import/1',
    source: { key: 'question-extraction:extraction-choices', name: 'question-extraction', generated_on: '2026-12-31' },
    questions: [
      { id: 'root', text: 'How can the questions that papers answer be turned into a graph?', parent: null },
      ...groups.map((g, i) => ({ id: `g${i + 1}`, text: `${g}?`, parent: 'root' })),
      ...list.map((c) => ({ id: c.key, text: c.question, parent: `g${groups.indexOf(c.group) + 1}` })),
    ],
    answers: list.filter((c) => c.way).map((c) => ({
      id: `${c.key}:question-extraction`, question: c.key, url: c.way, title: 'question-extraction',
      published_on: '2026-12-31', publisher: 'GitHub', comment: c.here,
    })),
  };
}

module.exports = { graphDec20, graphDec28, sample, sampleWhere, existingData, choices, choicesChangeable, choicesAsGraph };
