// reviewer.js — Multi-agent QA panel
//
// Runs N reviewer agents in parallel, each scoring an artifact from a
// different perspective. Returns pass/fail + aggregated feedback.
//
// Usage:
//   const { createReviewPanel } = require('./reviewer');
//   const review = createReviewPanel([...reviewerConfigs]);
//   const result = await review(artifact);

const { generateText, parseJsonResponse } = require('./ai');

/**
 * Run deterministic (non-AI) checks on an artifact.
 * @param {object} artifact — the thing being reviewed
 * @param {Array<function>} checks — array of (artifact) => string|null
 * @returns {string[]} list of issues found
 */
function runDeterministicChecks(artifact, checks = []) {
  const issues = [];
  for (const check of checks) {
    const result = check(artifact);
    if (result) {
      if (Array.isArray(result)) issues.push(...result);
      else issues.push(result);
    }
  }
  return issues;
}

/**
 * Call a single AI reviewer.
 * @param {string} role — display name
 * @param {string} systemPrompt — reviewer personality
 * @param {string} artifactText — stringified artifact to review
 * @returns {Promise<{role, score, issues}>}
 */
async function callReviewer(role, systemPrompt, artifactText) {
  try {
    const text = await generateText(
      systemPrompt,
      `Review this artifact:\n\n${artifactText}`,
      { maxTokens: 1000, temperature: 0.2, json: true }
    );

    const parsed = parseJsonResponse(text);

    return {
      role,
      score: typeof parsed.score === 'number' ? parsed.score : 5,
      issues: Array.isArray(parsed.issues) ? parsed.issues : [],
    };
  } catch (err) {
    console.log(`    ${role} review failed: ${err.message}`);
    return { role, score: 7, issues: [`Review error: ${err.message}`] };
  }
}

/**
 * Create a review panel from reviewer configurations.
 *
 * @param {Array<object>} reviewers — each with:
 *   - name: string (display name)
 *   - buildPrompt: (artifact) => string (system prompt builder)
 * @param {object} [options]
 * @param {number} [options.passThreshold=6] — minimum score to pass
 * @param {Array<function>} [options.deterministicChecks] — pre-AI checks
 * @returns {function} review(artifact) => Promise<{pass, scores, feedback}>
 */
function createReviewPanel(reviewers, options = {}) {
  const { passThreshold = 6, deterministicChecks = [] } = options;

  return async function review(artifact) {
    const artifactText = typeof artifact === 'string'
      ? artifact
      : JSON.stringify(artifact, null, 2);

    // Run deterministic checks first
    const preCheckIssues = runDeterministicChecks(artifact, deterministicChecks);

    // Run all AI reviewers in parallel
    const results = await Promise.all(
      reviewers.map(r => callReviewer(r.name, r.buildPrompt(artifact), artifactText))
    );

    // Aggregate
    const scores = {};
    for (const r of results) {
      scores[r.role] = r.score;
    }

    const minScore = Math.min(...results.map(r => r.score));
    const allFeedback = [
      ...preCheckIssues,
      ...results.flatMap(r => r.issues),
    ];

    // Log
    if (preCheckIssues.length > 0) {
      console.log(`    Pre-checks:  ${preCheckIssues.length} issue(s) — ${preCheckIssues.join('; ')}`);
    }
    for (const r of results) {
      console.log(`    ${r.role.padEnd(20)} ${r.score}/10${r.issues.length ? ' — ' + r.issues.join('; ') : ''}`);
    }
    console.log(`    Overall:     ${minScore >= passThreshold ? 'PASS' : 'FAIL'} (min score: ${minScore})`);

    return {
      pass: minScore >= passThreshold,
      scores,
      feedback: allFeedback,
    };
  };
}

module.exports = { createReviewPanel, callReviewer, runDeterministicChecks };
