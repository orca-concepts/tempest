import React, { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { communitiesAPI } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import useIsPhone from '../utils/useIsPhone';
import ExtractionToolForm from '../components/ExtractionToolForm';
import ChoiceFeedbackPanel, { longDate } from '../components/ChoiceFeedbackPanel';

// Phase 87a: "How this graph is made" — the public page of a curated community's
// choices, mounted in AppShell like the "What changed" page. Everything is read from
// GET /api/communities/:slug/how. #<key> shows a choice; ?talk=<key> opens its
// discussion (from the owner's inbox). House style: inline styles, no colour, no
// italics, no emoji. Nothing from the file becomes HTML or a link except the address of
// a way, the tool's address and the example questions.
const FONT = '"EB Garamond", Georgia, serif';

function parseSlug(pathname) {
  const m = pathname.match(/^\/c\/([^/]+)\/how$/);
  return m ? m[1] : null;
}
const localDate = (ts) => {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return longDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
};
// Only what the page shows: a tool, choices, both or neither.
const cannotVerify = (tool, choices) => (
  tool && choices ? 'Orca cannot verify that this tool was used, or that the choices below were followed.'
    : tool ? 'Orca cannot verify that this tool was used.'
      : choices ? 'Orca cannot verify that the choices below were followed.'
        : 'Orca cannot verify how this graph was made.'
);

// Links to a question's card; AppShell opens them in place. ("Other ways of doing this"
// links to the answer, /link/<id>, which always shows the card that holds it.)
const conceptHref = (conceptId, path) => `/concept/${conceptId}?path=${(path || []).join(',')}`;
const isGitHub = (url) => /^https?:\/\/([^/]+\.)?github\.com\//i.test(url || '');
const Out = ({ href, children, style }) => <a href={href} target="_blank" rel="noopener noreferrer" style={style}>{children}</a>;
const wayLink = (way) => <Out href={way} style={styles.textLink}>{isGitHub(way) ? 'See it on GitHub' : 'See it in the tool'}</Out>;

const Choice = ({ choice: c, isPhone, highlighted, onTalk }) => {
  const [example, setExample] = useState(false);
  const [earlier, setEarlier] = useState(false);
  const hasExample = !!c.example && (!!c.example.note || c.example.questions.length > 0);
  return (
    <div id={`choice-${c.key}`} style={{ ...styles.choice, ...(isPhone ? { padding: '14px 16px' } : {}), ...(highlighted ? styles.highlighted : {}) }}>
      <h3 style={styles.question}>{c.question}</h3>
      <div style={styles.here}>{c.here}</div>
      {c.result && <div style={styles.result}>{c.result}</div>}
      {c.since && (
        <div style={styles.since}>
          Since {longDate(c.since)}.{' '}
          {c.earlier.length > 0 && (
            <button type="button" style={styles.textLink} onClick={() => setEarlier((v) => !v)} aria-expanded={earlier}>{earlier ? '▾' : '▸'} Earlier ({c.earlier.length})</button>
          )}
        </div>
      )}
      {earlier && c.earlier.map((e) => (
        <div key={e.version} style={styles.earlier}>
          <div style={styles.small}>Until {longDate(e.until)}</div>
          <div style={{ ...styles.here, fontSize: '15px' }}>{e.here}</div>
          {e.result && <div style={{ ...styles.result, fontSize: '14px' }}>{e.result}</div>}
          <div style={styles.links}>
            {e.comments > 0 && <button type="button" style={styles.textLink} onClick={() => onTalk(c, e.version)}>{e.comments} comment{e.comments === 1 ? '' : 's'}</button>}
            {e.way && wayLink(e.way)}
          </div>
        </div>
      ))}
      {example && hasExample && (
        <div style={styles.example}>
          {c.example.note && <div style={styles.small}>{c.example.note}</div>}
          <div style={styles.exampleRow}>
            {c.example.questions.map((q) => (
              <div key={`${q.conceptId}-${q.path.join('.')}`} style={styles.exampleCard}><a href={conceptHref(q.conceptId, q.path)} style={styles.link}>{q.name}</a></div>
            ))}
          </div>
        </div>
      )}
      <div style={styles.links}>
        {hasExample && <button type="button" style={styles.textLink} onClick={() => setExample((v) => !v)} aria-expanded={example}>{example ? '▾' : '▸'} Example</button>}
        <button type="button" style={styles.textLink} onClick={() => onTalk(c, null)}>Discuss here{c.comments > 0 ? ` (${c.comments})` : ''}</button>
        {c.otherWay && <a href={`/link/${c.otherWay.linkId}`} style={styles.textLink}>Other ways of doing this</a>}
        {c.way && wayLink(c.way)}
      </div>
    </div>
  );
};

function CommunityHow({ onRequestLogin }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { isGuest, user } = useAuth();
  const isPhone = useIsPhone();
  const slug = parseSlug(location.pathname);

  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [talk, setTalk] = useState(null); // { choice, version }
  const [lit, setLit] = useState(null);
  const [basicsOpen, setBasicsOpen] = useState(false);
  const [editingTool, setEditingTool] = useState(false);
  const reqGen = useRef(0);

  // Reads again without a loading flash, so that the page keeps its place.
  const load = () => {
    const gen = ++reqGen.current;
    if (!slug) { setState({ loading: false, error: 'not_found', data: null }); return; }
    communitiesAPI.getHow(slug)
      .then((res) => { if (gen === reqGen.current) setState({ loading: false, error: null, data: res.data }); })
      .catch((err) => {
        if (gen !== reqGen.current) return;
        const code = err.response?.data?.code;
        setState((prev) => (prev.data ? prev : { loading: false, error: code === 'curated_only' ? 'open' : (err.response?.status === 404 ? 'not_found' : 'error'), data: null }));
      });
  };
  useEffect(() => { setState({ loading: true, error: null, data: null }); setTalk(null); load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [slug]);

  // #same: show that choice. ?talk=same: also open its discussion.
  const ready = !state.loading && !!state.data;
  useEffect(() => {
    if (!ready) return undefined;
    const key = decodeURIComponent((location.hash || '').replace(/^#/, ''));
    const talkKey = new URLSearchParams(location.search).get('talk');
    const choice = (state.data.choices || []).find((c) => c.key === (talkKey || key));
    if (!choice) return undefined;
    const el = document.getElementById(`choice-${choice.key}`);
    if (el) el.scrollIntoView({ block: 'center' });
    setLit(choice.key);
    if (talkKey) {
      setTalk({ choice, version: null });
      navigate(`${location.pathname}#${choice.key}`, { replace: true });
    }
    const t = setTimeout(() => setLit(null), 3000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, slug, location.hash]);

  if (state.loading) return <div style={styles.page}><div style={styles.small}>Loading…</div></div>;
  if (state.error) {
    return (
      <div style={styles.page}>
        <div style={styles.para}>{state.error === 'open' ? 'This community has no page of choices.' : state.error === 'not_found' ? 'This page is not available.' : 'Could not load this page.'}</div>
      </div>
    );
  }

  const d = state.data;
  const groups = [];
  for (const c of d.choices) {
    let g = groups.find((x) => x.name === c.group);
    if (!g) { g = { name: c.group, choices: [] }; groups.push(g); }
    g.choices.push(c);
  }
  const current = talk && d.choices.find((c) => c.key === talk.choice.key);

  return (
    <div style={{ ...styles.page, ...(isPhone ? styles.pagePhone : {}) }}>
      <div style={styles.head}>
        <a href={`/c/${d.community.slug}`} style={styles.backLink}>{'←'} {d.community.name}</a>
        <h1 style={styles.h1}>How this graph is made</h1>
        {d.state !== 'blank' && (
          <>
            <div style={styles.toolRow}>
              <span>Extraction Tool: {d.tool ? <Out href={d.tool.url} style={styles.link}>{d.tool.display}</Out> : (d.toolName || 'not given')}</span>
              {d.isOwner && <button type="button" style={styles.button} onClick={() => setEditingTool(true)}>{d.tool ? 'Change the link' : 'Add the link'}</button>}
            </div>
            <div style={styles.para}>
              {cannotVerify(!!(d.tool || d.toolName), d.choices.length > 0)} You can check the answers: each one links to its paper{d.sourceLocationCoverage >= 0.9 ? ' and says where in it to look' : ''}.
            </div>
          </>
        )}
        {d.state === 'blank' && (
          <>
            <div style={styles.para}>Nothing has been imported here. The questions and answers were added by hand.</div>
            {d.isOwner && <div><button type="button" style={styles.button} onClick={() => setEditingTool(true)}>Add the link to a tool</button></div>}
          </>
        )}
        {d.state === 'no_choices' && <div style={styles.para}>The choices behind this graph have not been described yet.</div>}
        {d.state === 'full' && (
          <div style={styles.para}>Each choice could have been made differently.{d.lastImport ? ` Last import ${localDate(d.lastImport)}.` : ''}</div>
        )}
      </div>

      {groups.map((g) => (
        <section key={g.name} style={styles.group}>
          <h2 style={styles.h2}>{g.name}</h2>
          <div style={styles.card}>
            {g.choices.map((c, i) => (
              <div key={c.key} style={i > 0 ? styles.divider : undefined}>
                <Choice choice={c} isPhone={isPhone} highlighted={lit === c.key} onTalk={(choice, version) => setTalk({ choice, version })} />
              </div>
            ))}
          </div>
        </section>
      ))}

      {d.basics.length > 0 && (
        <div>
          <button type="button" style={{ ...styles.textLink, fontSize: '15px' }} onClick={() => setBasicsOpen((v) => !v)} aria-expanded={basicsOpen}>{basicsOpen ? '▾' : '▸'} The tool’s other rules ({d.basics.length})</button>
          {basicsOpen && <ul style={styles.basics}>{d.basics.map((b, i) => <li key={i} style={styles.basic}>{b}</li>)}</ul>}
        </div>
      )}
      {d.state === 'full' && longDate(d.choicesAsOf) && <div style={styles.small}>The choices and numbers come from the tool, as of {longDate(d.choicesAsOf)}.</div>}

      {editingTool && (
        <ExtractionToolForm
          communityId={d.community.id}
          currentUrl={d.tool ? d.tool.url : ''}
          ownerMethod={d.ownerMethod || {}}
          isCopy={d.isCopy}
          onClose={() => setEditingTool(false)}
          onSaved={() => { setEditingTool(false); load(); }}
        />
      )}
      {talk && (
        <ChoiceFeedbackPanel
          key={talk.choice.key}
          communityId={d.community.id}
          choiceKey={talk.choice.key}
          question={(current || talk.choice).question}
          currentResult={(current || talk.choice).result}
          atVersion={talk.version}
          isGuest={isGuest}
          currentUserId={user ? user.id : null}
          onRequestLogin={onRequestLogin}
          onClose={() => setTalk(null)}
          onChanged={load}
        />
      )}
    </div>
  );
}

const styles = {
  page: { maxWidth: '860px', margin: '0 auto', padding: '24px 24px 60px', fontFamily: FONT, color: '#333', display: 'flex', flexDirection: 'column', gap: '22px', boxSizing: 'border-box' },
  pagePhone: { padding: '16px 16px 60px' },
  head: { display: 'flex', flexDirection: 'column', gap: '9px' },
  backLink: { fontSize: '15px', color: '#555', textDecoration: 'underline', fontFamily: FONT },
  h1: { margin: 0, fontSize: '26px', fontWeight: '600', color: '#222', fontFamily: FONT },
  h2: { margin: 0, fontSize: '19px', fontWeight: '600', color: '#222', fontFamily: FONT },
  toolRow: { display: 'flex', flexWrap: 'wrap', gap: '8px 16px', alignItems: 'center', fontSize: '17px', fontFamily: FONT, overflowWrap: 'anywhere' },
  para: { fontSize: '15px', lineHeight: 1.45, color: '#555', fontFamily: FONT },
  group: { display: 'flex', flexDirection: 'column', gap: '8px' },
  card: { backgroundColor: 'white', border: '1px solid #e8e4dc', borderRadius: '6px', overflow: 'hidden' },
  divider: { borderTop: '1px solid #eee9e0' },
  choice: { padding: '15px 20px', display: 'flex', flexDirection: 'column', gap: '6px', transition: 'background-color 0.6s' },
  highlighted: { backgroundColor: '#f3efe4' },
  question: { margin: 0, fontSize: '18px', fontWeight: '600', color: '#222', lineHeight: 1.3, fontFamily: FONT, overflowWrap: 'anywhere' },
  here: { fontSize: '16px', lineHeight: 1.42, fontFamily: FONT, whiteSpace: 'pre-line', overflowWrap: 'anywhere' },
  result: { fontSize: '15px', lineHeight: 1.42, color: '#666', fontFamily: FONT, whiteSpace: 'pre-line', overflowWrap: 'anywhere' },
  since: { fontSize: '14px', color: '#777', fontFamily: FONT },
  earlier: { borderLeft: '2px solid #d8d4cc', paddingLeft: '14px', display: 'flex', flexDirection: 'column', gap: '4px' },
  small: { fontSize: '14px', color: '#777', fontFamily: FONT, overflowWrap: 'anywhere' },
  example: { display: 'flex', flexDirection: 'column', gap: '6px' },
  exampleRow: { display: 'flex', flexWrap: 'wrap', gap: '10px' },
  exampleCard: { flex: '1 1 260px', minWidth: 0, backgroundColor: '#faf9f7', border: '1px solid #e8e4dc', borderRadius: '4px', padding: '9px 12px', fontSize: '15px', lineHeight: 1.4, fontFamily: FONT, overflowWrap: 'anywhere' },
  links: { display: 'flex', flexWrap: 'wrap', gap: '6px 18px', marginTop: '2px' },
  link: { color: '#333', textDecoration: 'underline', textUnderlineOffset: '3px', fontFamily: FONT },
  textLink: { background: 'none', border: 'none', padding: 0, color: '#555', fontSize: '14px', textDecoration: 'underline', textUnderlineOffset: '3px', cursor: 'pointer', fontFamily: FONT, textAlign: 'left' },
  button: { padding: '4px 14px', backgroundColor: 'white', color: '#333', border: '1px solid #333', borderRadius: '4px', cursor: 'pointer', fontSize: '14px', fontFamily: FONT },
  basics: { margin: '8px 0 0', paddingLeft: '22px' },
  basic: { fontSize: '15px', lineHeight: 1.5, color: '#444', fontFamily: FONT, overflowWrap: 'anywhere' },
};

export default CommunityHow;
