import React, { useState, useEffect } from 'react';
import { conceptsAPI } from '../services/api';
import useIsPhone from '../utils/useIsPhone';

const Breadcrumb = ({ path, currentConcept, currentAttribute, onBreadcrumbClick }) => {
  const [conceptNames, setConceptNames] = useState({});
  const isPhone = useIsPhone();
  // Phone: collapse a long path to Root / … / immediate parent until expanded.
  const [expanded, setExpanded] = useState(false);
  const pathKey = (path || []).join(',');
  useEffect(() => { setExpanded(false); }, [pathKey]);

  useEffect(() => {
    // Fetch names for all concepts in path (except the current one)
    const fetchNames = async () => {
      if (path.length <= 1) return; // Only current concept, no need to fetch
      
      const idsToFetch = path.slice(0, -1); // Exclude current concept
      if (idsToFetch.length === 0) return;
      
      try {
        const response = await conceptsAPI.getConceptNames(idsToFetch.join(','));
        const nameMap = {};
        response.data.concepts.forEach(c => {
          nameMap[c.id] = c.name;
        });
        setConceptNames(nameMap);
      } catch (error) {
        console.error('Failed to fetch concept names:', error);
      }
    };
    
    fetchNames();
  }, [path]);
  
  // Show the full question text (wrapping onto multiple lines as needed). Only
  // truncate at a length long enough to cause real layout problems.
  const truncateName = (name, maxLength = 300) => {
    if (name.length <= maxLength) return name;
    return name.substring(0, maxLength) + '...';
  };

  const rootCrumb = (
    <span style={styles.crumb} onClick={() => onBreadcrumbClick(0)}>
      Root
    </span>
  );

  // An ancestor crumb. `sliceIndex` is its position in path.slice(0, -1); the
  // click target is sliceIndex + 1 (index 0 is Root), matching handleBreadcrumbClick.
  const ancestorCrumb = (conceptId, sliceIndex) => {
    const fullName = conceptNames[conceptId] || `Question ${conceptId}`;
    return (
      <span
        style={styles.crumb}
        onClick={() => onBreadcrumbClick(sliceIndex + 1)}
        title={fullName}
      >
        {truncateName(fullName)}
      </span>
    );
  };

  const ancestors = path.slice(0, -1); // root-to-parent concept ids (current omitted)

  // Phone: omit the current question (the title sits directly below). With two or
  // more ancestors, collapse the middle to a "…" button until expanded; with zero
  // or one ancestor, show what exists with no trailing separator.
  if (isPhone) {
    if (ancestors.length >= 2 && !expanded) {
      const lastIndex = ancestors.length - 1;
      return (
        <div style={styles.breadcrumb}>
          {rootCrumb}
          <span style={styles.separator}>/</span>
          <button
            type="button"
            style={styles.ellipsisBtn}
            aria-label="Show full path"
            onClick={() => setExpanded(true)}
          >
            …
          </button>
          <span style={styles.separator}>/</span>
          {ancestorCrumb(ancestors[lastIndex], lastIndex)}
        </div>
      );
    }
    return (
      <div style={styles.breadcrumb}>
        {rootCrumb}
        {ancestors.map((conceptId, index) => (
          <React.Fragment key={conceptId}>
            <span style={styles.separator}>/</span>
            {ancestorCrumb(conceptId, index)}
          </React.Fragment>
        ))}
      </div>
    );
  }

  return (
    <div style={styles.breadcrumb}>
      {rootCrumb}

      {ancestors.map((conceptId, index) => (
        <React.Fragment key={conceptId}>
          <span style={styles.separator}>/</span>
          {ancestorCrumb(conceptId, index)}
        </React.Fragment>
      ))}

      {currentConcept && (
        <>
          <span style={styles.separator}>/</span>
          <span
            style={styles.currentCrumb}
            title={currentConcept.name}
          >
            {truncateName(currentConcept.name)}
          </span>
        </>
      )}
    </div>
  );
};

const styles = {
  breadcrumb: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    fontSize: '14px',
    flexWrap: 'wrap',
    fontFamily: '"EB Garamond", Georgia, serif',
  },
  crumb: {
    color: '#333',
    cursor: 'pointer',
    textDecoration: 'underline',
    position: 'relative',
    fontFamily: '"EB Garamond", Georgia, serif',
    maxWidth: '100%',
    overflowWrap: 'break-word',
    wordBreak: 'break-word',
  },
  currentCrumb: {
    color: '#333',
    fontWeight: '500',
    position: 'relative',
    fontFamily: '"EB Garamond", Georgia, serif',
    maxWidth: '100%',
    overflowWrap: 'break-word',
    wordBreak: 'break-word',
  },
  separator: {
    color: '#999',
  },
  ellipsisBtn: {
    background: 'none',
    border: 'none',
    cursor: 'pointer',
    color: '#333',
    textDecoration: 'underline',
    fontFamily: '"EB Garamond", Georgia, serif',
    fontSize: '14px',
    padding: 0,
    lineHeight: 1,
  },
  attributeTag: {
    color: '#888',
    fontWeight: '400',
    fontSize: '13px',
  },
};

export default Breadcrumb;
