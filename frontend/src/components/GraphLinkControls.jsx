import React from 'react';
import { votesAPI, conceptsAPI } from '../services/api';
import { GraphLinkList, QuestionRow } from './GraphLinkList';

// Phase 85b: the "links inside the graph" controls built on the shared GraphLinkList
// (SamePaperExpander is the fifth). All read-only. Curated communities only; the
// callers only render them when the relevant count is > 0.
const FONT = '"EB Garamond", Georgia, serif';

function hostOf(url) {
  try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; }
}

// A single named work line below the comment: "Disputes: <text>" or "Repeats:
// <text>", the work's title as a link when there is an address, and — when that
// paper also answers other questions here — a "That paper answers N other questions
// here" expander (same rows as "This paper answers N"). onOpenQuestion(question).
export const NamedWorkLine = ({ work, onOpenQuestion }) => {
  const label = work.relation === 'replicates' ? 'Repeats: ' : 'Disputes: ';
  return (
    <div style={styles.namedWrap}>
      <div style={styles.namedText}>
        <span style={styles.namedLabel}>{label}</span>{work.text}
      </div>
      {work.url && (
        <div style={styles.namedTitleRow}>
          <a href={work.url} target="_blank" rel="noopener noreferrer" style={styles.namedTitle}>
            {work.title || hostOf(work.url)}
          </a>
        </div>
      )}
      {work.otherQuestionCount > 0 && (
        <GraphLinkList
          label={`That paper answers ${work.otherQuestionCount} other ${work.otherQuestionCount === 1 ? 'question' : 'questions'} here`}
          load={() => votesAPI.getNamedWorkQuestions(work.id).then(({ data }) => data.questions || [])}
          keyOf={(q) => q.edgeId}
          renderItem={(q) => <QuestionRow q={q} onOpen={onOpenQuestion} />}
        />
      )}
    </div>
  );
};

// "Later work bears on this (N)" (direction 'later', on the earlier answer) or
// "Bears on N earlier answers" (direction 'earlier', on the later answer). Each row
// opens the other question's card in place scrolled to its answer; below it the
// stored sentence, then the muted answer title/date and parent line.
export const BearsOnExpander = ({ linkId, direction, count = 0, onOpenAnswer }) => {
  if (!count || count <= 0) return null;
  const label = direction === 'later'
    ? `Later work bears on this (${count})`
    : `Bears on ${count} earlier ${count === 1 ? 'answer' : 'answers'}`;
  return (
    <GraphLinkList
      label={label}
      note="AI-written comparison"
      load={() => votesAPI.getBearsOn(linkId, direction).then(({ data }) => data.items || [])}
      keyOf={(it, i) => `${it.edgeId}-${it.linkId}-${i}`}
      renderItem={(it) => (
        <div style={styles.bearsItem}>
          <button
            type="button"
            style={styles.bearsName}
            onClick={(e) => { e.stopPropagation(); if (onOpenAnswer) onOpenAnswer(it); }}
          >
            {it.name}
          </button>
          <div style={styles.bearsText}>{it.text}</div>
          <div style={styles.bearsSub}>
            {[it.answerTitle, it.publishedOn].filter(Boolean).join(' · ')}
            {(it.answerTitle || it.publishedOn) ? ' · ' : ''}
            {it.sameParent ? 'on this page' : `under: ${it.parentName || 'the top level'}`}
          </div>
        </div>
      )}
    />
  );
};

// "Drawn from N questions": the source questions an AI-written question was drawn
// from, in the stored order. Each opens its card in place.
export const DrawnFromExpander = ({ edgeId, count = 0, onOpenQuestion }) => {
  if (!count || count <= 0) return null;
  return (
    <GraphLinkList
      label={`Drawn from ${count} ${count === 1 ? 'question' : 'questions'}`}
      load={() => conceptsAPI.getDrawnFrom(edgeId).then(({ data }) => data.questions || [])}
      keyOf={(q) => q.edgeId}
      renderItem={(q) => <QuestionRow q={q} onOpen={onOpenQuestion} />}
    />
  );
};

const styles = {
  namedWrap: { marginTop: '4px', fontFamily: FONT },
  namedText: { fontSize: '13px', color: '#555', fontFamily: FONT, lineHeight: 1.4, overflowWrap: 'anywhere', wordBreak: 'break-word' },
  namedLabel: { color: '#777' },
  namedTitleRow: { marginTop: '1px' },
  namedTitle: { fontSize: '12px', color: '#777', fontFamily: FONT, textDecoration: 'underline', overflowWrap: 'anywhere', wordBreak: 'break-word' },
  bearsItem: { display: 'flex', flexDirection: 'column', gap: '2px' },
  bearsName: { fontSize: '13px', color: '#555', fontFamily: FONT, textAlign: 'left', border: 'none', background: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline', overflowWrap: 'anywhere', wordBreak: 'break-word' },
  bearsText: { fontSize: '12px', color: '#666', fontFamily: FONT, lineHeight: 1.4, overflowWrap: 'anywhere', wordBreak: 'break-word' },
  bearsSub: { fontSize: '11px', color: '#999', fontFamily: FONT, overflowWrap: 'anywhere', wordBreak: 'break-word' },
};

export default { NamedWorkLine, BearsOnExpander, DrawnFromExpander };
