import React from 'react';
import { votesAPI } from '../services/api';
import { GraphLinkList, QuestionRow } from './GraphLinkList';

// Phase 83b: on a curated answer, a collapsed control "This paper answers N other
// questions here". Opened, it lists the other visible questions this paper answers
// in the community; each opens that question's card in place (scrolled to its
// answer). Hidden when count is 0. Refactored in Phase 85b onto the shared
// GraphLinkList so the five "links inside the graph" controls behave identically.
// onOpenQuestion(question) → { conceptId, graphPath, linkId, name, parentName, sameParent }.
const SamePaperExpander = ({ linkId, count = 0, onOpenQuestion }) => {
  if (!count || count <= 0) return null;
  return (
    <GraphLinkList
      label={`This paper answers ${count} other ${count === 1 ? 'question' : 'questions'} here`}
      load={() => votesAPI.getSamePaper(linkId).then(({ data }) => data.questions || [])}
      keyOf={(q) => q.edgeId}
      renderItem={(q) => <QuestionRow q={q} onOpen={onOpenQuestion} />}
    />
  );
};

export default SamePaperExpander;
