import React from 'react';

const QuestionExtractionPage = () => {
  return (
    <div style={styles.container}>
      <p style={styles.paragraph}>
        A research paper usually answers more than one concrete question. The Closed Question Extraction Framework is an open specification and toolkit for finding those questions with AI assistance and human review, then grouping them under the open goal questions they serve.
      </p>
      <p style={styles.paragraph}>
        It is meant for journals that want to organize their published work by the questions it answers, and for anyone building tools on the same idea. It includes the specification, a format for the results, prompts that work with any AI model, and a small command-line tool. Authors and editors confirm or correct what the AI proposes.
      </p>
      <p style={styles.paragraph}>
        The framework is an early prototype, published to gather feedback. Corrections and suggestions are welcome as issues on GitHub.
      </p>
      <p style={styles.paragraph}>
        <a href="https://github.com/orca-concepts/question-extraction" style={styles.subtleLink} target="_blank" rel="noopener noreferrer">github.com/orca-concepts/question-extraction</a>
      </p>
    </div>
  );
};

const styles = {
  container: {
    maxWidth: '760px',
    padding: '40px 20px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#333',
    lineHeight: 1.6,
  },
  paragraph: {
    fontSize: '18px',
    fontFamily: '"EB Garamond", Georgia, serif',
    color: '#333',
  },
  subtleLink: {
    color: 'inherit',
    textDecoration: 'underline',
    textDecorationColor: '#ccc',
    textUnderlineOffset: '2px',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
};

export default QuestionExtractionPage;
