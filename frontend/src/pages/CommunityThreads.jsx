import React, { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { communitiesAPI } from '../services/api';
import useIsPhone from '../utils/useIsPhone';

// Phase 88: "Threads" — a public page showing what exists only because the questions
// of a graph are linked to each other: a paper asks, a later paper answers and asks
// the next. Mounted in AppShell like "How this graph is made". Everything is read from
// GET /api/communities/:slug/threads (guest-readable, curated communities only).
// Nothing in the graph changes. No AI. Drawn after docs/mockups/phase88-threads.png.
// House style: inline styles, no colour, no italics, no emoji beyond ▸ ▾ ←. Questions
// link to their cards; AppShell opens them in place. Paper titles open in a new tab.
const FONT = '"EB Garamond", Georgia, serif';

function parseSlug(pathname) {
  const m = pathname.match(/^\/c\/([^/]+)\/threads$/);
  return m ? m[1] : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "2025-08" -> "Aug 2025", which never breaks over two lines; anything else -> "".
const monthName = (m) => {
  const r = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(m || '');
  return r ? `${MONTHS[Number(r[2]) - 1]}\u00a0${r[1]}` : '';
};
const hostOf = (url) => { try { return new URL(url).host.replace(/^www\./, ''); } catch { return url || ''; } };
const paperLabel = (p) => (p && p.title ? p.title : hostOf(p ? p.url : ''));
const plural = (n, one, many) => (n === 1 ? one : many);
const keyOf = (q) => `${q.conceptId}-${(q.path || []).join('.')}`;

// A question, as a link to its card; AppShell opens it in place.
const Question = ({ q, style }) => (
  <a href={`/concept/${q.conceptId}?path=${(q.path || []).join(',')}`} style={{ ...styles.question, ...style }}>{q.name}</a>
);
const Paper = ({ p }) => <a href={p.url} target="_blank" rel="noopener noreferrer" style={styles.paper}>{paperLabel(p)}</a>;
const AskedBy = ({ p }) => <>Asked by <Paper p={p} />{monthName(p.month) ? `, ${monthName(p.month)}` : ''}</>;

// The papers that answered a question, on a line with a dot for each. Every branch
// stands inside the one before it, so a step is added once per level. On a phone it is
// 20 pixels, and from the fourth level on nothing more is added: the line ends there.
const Line = ({ items, asked, level = 1, isPhone }) => {
  const flat = level > (isPhone ? 3 : 8);
  const pad = flat ? 0 : (isPhone ? 13 : 24);
  return (
    <div style={flat ? styles.lineFlat : { ...styles.line, marginLeft: isPhone ? '5px' : '6px', paddingLeft: `${pad}px` }}>
      {items.map((it, i) => (
        <div key={i} style={styles.stop}>
          {!flat && <span aria-hidden="true" style={{ ...styles.dot, left: `-${pad + 7}px` }} />}
          {!flat && i === items.length - 1 && <span aria-hidden="true" style={{ ...styles.lineEnd, left: `-${pad + 4}px` }} />}
          <div style={styles.by}>
            {monthName(it.paper.month)} <Paper p={it.paper} /> answered part of it
          </div>
          {/* The paper's own question stands before its answer: "No" refers to that one.
              It is left out only when the answer is on the very question that was asked. */}
          {keyOf(it.question) !== keyOf(asked) && <Question q={it.question} style={styles.ownQuestion} />}
          {it.answer && <div style={styles.answer}>{it.answer}</div>}
          {(it.next || []).map((t) => (
            <div key={keyOf(t.question)} style={styles.next}>
              <div style={styles.by}>and asked</div>
              <Question q={t.question} style={{ ...styles.askedQuestion, fontSize: isPhone ? '17px' : '18px' }} />
              <Line items={t.answers} asked={t.question} level={level + 1} isPhone={isPhone} />
            </div>
          ))}
          {it.unanswered > 0 && (
            <div style={styles.unanswered}>and asked {it.unanswered} {plural(it.unanswered, 'question', 'questions')} nobody here has answered yet</div>
          )}
        </div>
      ))}
    </div>
  );
};

// A row: a number with what it counts, the question, and who asked it. With `children`
// it can be opened. `opened` replaces the whole row while it is open (a thread is then
// drawn from its first question on).
const Row = ({ n, label, question, asker, show, defaultOpen = false, opened, children, first, isPhone }) => {
  const [open, setOpen] = useState(defaultOpen);
  const btn = useRef(null);
  const pressed = useRef(false);
  // The button moves when the row opens or closes; the keyboard stays on it.
  useEffect(() => { if (pressed.current && btn.current) btn.current.focus({ preventScroll: true }); }, [open]);
  const toggle = show && (
    <button
      ref={btn}
      type="button"
      style={styles.toggle}
      aria-expanded={open}
      aria-label={`${open ? 'Close' : show}: ${question.name}`}
      onClick={() => { pressed.current = true; setOpen((v) => !v); }}
    >
      {open ? '▾ Close' : `▸ ${show}`}
    </button>
  );
  const edge = first ? {} : styles.rowBorder;
  if (open && opened) {
    return (
      <div style={{ ...styles.row, ...edge }}>
        <div style={styles.openTop}><span style={styles.openCount}>{n} {label}</span>{toggle}</div>
        {opened}
      </div>
    );
  }
  return (
    <div style={{ ...styles.row, ...edge }}>
      <div style={isPhone ? styles.gridPhone : styles.grid}>
        <div style={styles.count}><span style={isPhone ? styles.numberPhone : styles.number}>{n}</span>{label}</div>
        <div style={styles.rowText}>
          <Question q={question} style={styles.rowQuestion} />
          <div style={styles.by}><span style={toggle ? styles.askedBy : undefined}><AskedBy p={asker} /></span>{toggle && <>{' '}{toggle}</>}</div>
          {open && children}
        </div>
      </div>
    </div>
  );
};

// A part of the page: its rows in one card, "Show all N" below.
const Part = ({ title, lead, rows, total, initial, renderRow }) => {
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  const shown = all ? rows : rows.slice(0, initial);
  return (
    <section style={styles.part}>
      <h2 style={styles.h2}>{title}</h2>
      <div style={styles.lead}>{lead}</div>
      <div style={styles.card}>{shown.map((r, i) => renderRow(r, i))}</div>
      {!all && rows.length > initial && (
        <button type="button" style={{ ...styles.toggle, ...styles.showAll }} onClick={() => setAll(true)}>
          Show {total > rows.length ? `the first ${rows.length} of ${total}` : `all ${total}`}
        </button>
      )}
    </section>
  );
};

function CommunityThreads() {
  const location = useLocation();
  const isPhone = useIsPhone();
  const slug = parseSlug(location.pathname);
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const reqGen = useRef(0);

  useEffect(() => {
    const gen = ++reqGen.current;
    setState({ loading: true, error: null, data: null });
    if (!slug) { setState({ loading: false, error: 'not_found', data: null }); return undefined; }
    communitiesAPI.getThreads(slug)
      .then((res) => { if (gen === reqGen.current) setState({ loading: false, error: null, data: res.data }); })
      .catch((err) => {
        if (gen !== reqGen.current) return;
        const code = err.response?.data?.code;
        setState({ loading: false, error: code === 'curated_only' ? 'open' : (err.response?.status === 404 ? 'not_found' : 'error'), data: null });
      });
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  if (state.loading) return <div style={styles.page}><div style={styles.small}>Loading…</div></div>;
  if (state.error) {
    return (
      <div style={styles.page}>
        <div style={styles.para}>{state.error === 'open' ? 'This page is only for curated communities.' : state.error === 'not_found' ? 'This page is not available.' : 'Could not load this page.'}</div>
      </div>
    );
  }

  const d = state.data;
  const nothing = d.grown.length === 0 && d.picked.length === 0 && d.passed.length === 0;

  return (
    <div style={{ ...styles.page, ...(isPhone ? styles.pagePhone : {}) }}>
      <div style={styles.head}>
        <a href={`/c/${d.community.slug}`} style={styles.backLink}>{'←'} {d.community.name}</a>
        <h1 style={styles.h1}>Threads</h1>
        <div style={styles.lead}>
          How questions travel through this graph. A paper asks, a later paper answers, and asks the next.
          {d.asked > 0 && (
            <div>Papers asked {d.asked} {plural(d.asked, 'question', 'questions')} here. Later papers have answered {d.answered} of them, at least in part.</div>
          )}
        </div>
      </div>

      {nothing && <div style={styles.para}>No paper in this graph has answered a question that an earlier one asked.</div>}

      <Part
        title="What grew out of a question"
        lead={`${d.grownTotal} ${plural(d.grownTotal, 'question', 'questions')} led to an answer, and from there to further papers`}
        rows={d.grown}
        total={d.grownTotal}
        initial={3}
        renderRow={(r, i) => (
          <Row
            key={keyOf(r.tree.question)}
            first={i === 0}
            isPhone={isPhone}
            n={r.papers}
            label={`${plural(r.papers, 'paper', 'papers')} so far`}
            question={r.tree.question}
            asker={r.tree.asker}
            show="Show how"
            defaultOpen={i === 0}
            opened={(
              <>
                <div style={styles.by}>{monthName(r.tree.asker.month)} <Paper p={r.tree.asker} /> asked</div>
                <Question q={r.tree.question} style={{ ...styles.askedQuestion, fontSize: isPhone ? '18px' : '20px' }} />
                <Line items={r.tree.answers} asked={r.tree.question} isPhone={isPhone} />
              </>
            )}
          />
        )}
      />
      <Part
        title="Picked up most"
        lead="Questions one paper left open, and how many later papers answered part of them"
        rows={d.picked}
        total={d.pickedTotal}
        initial={5}
        renderRow={(r, i) => (
          <Row key={keyOf(r.question)} first={i === 0} isPhone={isPhone} n={r.count} label="later papers" question={r.question} asker={r.asker} show="Show which">
            <Line items={r.answers} asked={r.question} isPhone={isPhone} />
          </Row>
        )}
      />
      <Part
        title="Passed by"
        lead="No paper in this graph answers these, although the questions right beside them keep getting answers"
        rows={d.passed}
        total={d.passedTotal}
        initial={5}
        renderRow={(r, i) => (
          <Row key={keyOf(r.question)} first={i === 0} isPhone={isPhone} n={r.beside} label={`of ${r.of} beside it answered since`} question={r.question} asker={r.asker} />
        )}
      />

      <div style={styles.footer}>
        Counted by Orca from this graph. Which paper answers which question was decided when the graph was made, and can be wrong: comment on the card if it is.{' '}
        <a href={`/c/${d.community.slug}/how`} style={styles.link}>How this graph is made</a>
      </div>
    </div>
  );
}

const wrap = { fontFamily: FONT, overflowWrap: 'anywhere' };
const styles = {
  page: { maxWidth: '900px', margin: '0 auto', padding: '24px 24px 60px', fontFamily: FONT, color: '#333', display: 'flex', flexDirection: 'column', gap: '30px', boxSizing: 'border-box' },
  pagePhone: { padding: '16px 16px 60px' },
  head: { display: 'flex', flexDirection: 'column', gap: '8px' },
  backLink: { ...wrap, fontSize: '15px', color: '#555', textDecoration: 'underline' },
  h1: { margin: 0, fontSize: '26px', fontWeight: '600', color: '#222', fontFamily: FONT },
  h2: { margin: 0, fontSize: '20px', fontWeight: '600', color: '#222', fontFamily: FONT },
  para: { fontSize: '16px', lineHeight: 1.45, color: '#444', fontFamily: FONT },
  lead: { fontSize: '16px', lineHeight: 1.45, color: '#666', fontFamily: FONT },
  small: { fontSize: '14px', color: '#777', fontFamily: FONT },
  part: { display: 'flex', flexDirection: 'column', gap: '3px' },
  card: { backgroundColor: 'white', border: '1px solid #e8e4dc', borderRadius: '6px', padding: '4px 18px', marginTop: '9px' },
  row: { padding: '14px 0' },
  rowBorder: { borderTop: '1px solid #eee7db' },
  grid: { display: 'grid', gridTemplateColumns: '140px minmax(0, 1fr)', columnGap: '18px' },
  gridPhone: { display: 'flex', flexDirection: 'column', gap: '3px' },
  count: { fontSize: '15px', lineHeight: 1.3, color: '#333', fontFamily: FONT },
  number: { display: 'block', fontSize: '22px', lineHeight: 1.1, fontWeight: '600' },
  numberPhone: { fontSize: '22px', fontWeight: '600', marginRight: '6px' },
  rowText: { minWidth: 0 },
  rowQuestion: { fontSize: '17px', lineHeight: 1.4 },
  openTop: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px', marginBottom: '8px' },
  openCount: { fontSize: '17px', fontWeight: '600', color: '#333', fontFamily: FONT },
  question: { ...wrap, display: 'block', color: '#333', textDecoration: 'underline', textDecorationColor: '#d3ccbf', textUnderlineOffset: '3px' },
  askedQuestion: { fontWeight: '600', lineHeight: 1.36, color: '#222', marginTop: '2px' },
  ownQuestion: { fontSize: '16px', lineHeight: 1.4, marginTop: '1px', textDecorationColor: '#bbb' },
  paper: { ...wrap, color: '#555', textDecoration: 'underline', textUnderlineOffset: '2px' },
  by: { ...wrap, fontSize: '15px', lineHeight: 1.4, color: '#737373', marginTop: '2px' },
  askedBy: { marginRight: '5px' },
  answer: { ...wrap, fontSize: '15px', lineHeight: 1.42, color: '#737373', marginTop: '2px' },
  unanswered: { fontSize: '15px', lineHeight: 1.4, color: '#8a8a8a', fontFamily: FONT, marginTop: '6px' },
  next: { marginTop: '9px' },
  line: { borderLeft: '2px solid #333', marginTop: '10px', paddingTop: '2px' },
  lineFlat: { marginTop: '8px' },
  stop: { position: 'relative', padding: '4px 0 10px' },
  dot: { position: 'absolute', top: '10px', width: '12px', height: '12px', borderRadius: '50%', backgroundColor: '#333' },
  // Covers the line below the last dot.
  lineEnd: { position: 'absolute', top: '22px', bottom: '-2px', width: '6px', backgroundColor: 'white' },
  toggle: { background: 'none', border: 'none', padding: '2px 0', color: '#555', fontSize: '15px', textDecoration: 'underline', textUnderlineOffset: '3px', cursor: 'pointer', fontFamily: FONT, whiteSpace: 'nowrap' },
  showAll: { alignSelf: 'flex-start', marginTop: '8px', fontSize: '16px' },
  link: { color: '#333', textDecoration: 'underline', textUnderlineOffset: '3px', fontFamily: FONT },
  footer: { fontSize: '15px', lineHeight: 1.5, color: '#737373', fontFamily: FONT },
};

export default CommunityThreads;
