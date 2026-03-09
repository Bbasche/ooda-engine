// skill-memory.js — Learning agent that records patterns and injects them into prompts
//
// The skill memory is what makes the OODA loop accumulate intelligence over time.
// High-scoring outputs teach the system what works. Low-scoring outputs teach what to avoid.
// Skills are injected into future AI prompts as "LEARNED PREFERENCES".

const db = require('./db');

/**
 * Load skills for a domain, optionally filtered by category.
 * @param {string} domain — e.g. 'design', 'content', 'template', 'conversion'
 * @param {object} [conditions] — e.g. { category: 'api-docs' }
 * @returns {Array} skill rows sorted by confidence DESC
 */
function loadSkills(domain, conditions = {}) {
  return db.loadSkills(domain, conditions);
}

/**
 * Inject learned preferences into an AI prompt.
 * Appends a "LEARNED PREFERENCES" section with high-confidence skills.
 *
 * @param {string} prompt — the original prompt
 * @param {object} opts — { domain, category }
 * @returns {string} augmented prompt
 */
function applySkills(prompt, opts = {}) {
  const { domain, category } = opts;
  if (!domain) return prompt;

  const skills = loadSkills(domain, { category });
  if (skills.length === 0) return prompt;

  const relevant = skills.filter(s => s.confidence >= 0.4);
  if (relevant.length === 0) return prompt;

  const lines = relevant.map(s => {
    let line = `- ${s.pattern}`;
    if (s.recommendation) {
      try {
        const rec = JSON.parse(s.recommendation);
        if (rec.action) line += ` → ${rec.action}`;
      } catch { /* plain text is fine */ }
    }
    line += ` (confidence: ${(s.confidence * 100).toFixed(0)}%)`;
    return line;
  });

  const section = [
    '',
    '--- LEARNED PREFERENCES (from past evaluations) ---',
    ...lines,
    '--- END LEARNED PREFERENCES ---',
    '',
  ].join('\n');

  return prompt + section;
}

/**
 * Record a new observation/skill pattern.
 *
 * @param {object} data
 * @param {string} data.domain — e.g. 'design', 'content', 'template'
 * @param {string} data.pattern — human-readable pattern description
 * @param {object} [data.conditions] — JSON match criteria
 * @param {object} [data.recommendation] — JSON action
 * @param {string} [data.source] — where this came from ('rating', 'ooda', 'batch', 'manual')
 * @returns {number} skill ID
 */
function recordObservation(data) {
  const { domain, pattern, conditions, recommendation, source } = data;

  const existing = db.findSkill(domain, pattern);

  if (existing) {
    // Reinforce existing skill
    const newCount = existing.evidence_count + 1;
    const newConfidence = Math.min(1, existing.confidence + 0.05);
    db.updateSkill(existing.id, {
      confidence: newConfidence,
      evidence_count: newCount,
    });
    return existing.id;
  }

  // New skill
  const result = db.insertSkill({
    domain,
    pattern,
    confidence: 0.5,
    conditions: conditions ? JSON.stringify(conditions) : null,
    recommendation: recommendation ? JSON.stringify(recommendation) : null,
    evidence_count: 1,
    source: source || 'observation',
  });

  return result.lastInsertRowid;
}

/**
 * Learn from a scored artifact. High scores (>=8) become positive patterns.
 * Low scores (<=3) become anti-patterns. Middle scores are ignored.
 *
 * @param {object} artifact — { config, metadata } — whatever your system produces
 * @param {number} score — 1-10 rating
 * @param {string} [notes] — optional human notes
 * @param {object} [extractPatterns] — function(artifact) → array of { domain, key, value }
 * @returns {Array} skill IDs created/updated
 */
function learnFromScore(artifact, score, notes, extractPatterns) {
  const skills = [];
  const isGood = score >= 8;
  const isBad = score <= 3;

  if (!isGood && !isBad) return skills; // Only learn from strong signals

  // If the user provides a pattern extractor, use it
  if (extractPatterns) {
    const patterns = extractPatterns(artifact);
    for (const p of patterns) {
      const pattern = isGood
        ? `${p.value} works well for ${p.key}`
        : `${p.value} scores poorly for ${p.key}`;

      skills.push(recordObservation({
        domain: p.domain || 'general',
        pattern,
        conditions: p.conditions || {},
        recommendation: {
          action: isGood ? `prefer ${p.value}` : `avoid ${p.value}`,
          sentiment: isGood ? 'positive' : 'negative',
        },
        source: 'rating',
      }));
    }
  }

  // Learn from notes if provided
  if (notes && notes.trim()) {
    const notePattern = isGood
      ? `High-rated (${score}/10): "${notes.trim()}"`
      : `Low-rated (${score}/10): "${notes.trim()}"`;

    skills.push(recordObservation({
      domain: 'general',
      pattern: notePattern,
      recommendation: { notes: notes.trim(), score },
      source: 'rating',
    }));
  }

  return skills;
}

/**
 * Explain what the agent knows about a domain.
 * @param {string} domain
 * @param {object} [context]
 * @returns {string} human-readable explanation
 */
function explain(domain, context = {}) {
  const skills = loadSkills(domain, context);
  if (skills.length === 0) {
    return `No learned patterns for ${domain}. Rate some outputs to start learning.`;
  }

  const lines = [`Learned patterns for ${domain}:`];
  lines.push('');

  for (const skill of skills) {
    const conf = (skill.confidence * 100).toFixed(0);
    const evidence = skill.evidence_count;
    lines.push(`  [${conf}% confidence, ${evidence} evidence] ${skill.pattern}`);
    if (skill.recommendation) {
      try {
        const rec = JSON.parse(skill.recommendation);
        if (rec.action) lines.push(`    → ${rec.action}`);
      } catch {}
    }
  }

  return lines.join('\n');
}

/**
 * Get the agent's recommendation for a domain + context.
 * @param {string} domain
 * @param {object} context
 * @returns {object} { recommendations: [], reasoning: string }
 */
function decide(domain, context = {}) {
  const skills = loadSkills(domain, context);
  const positive = [];
  const negative = [];

  for (const skill of skills) {
    if (skill.confidence < 0.4) continue;
    try {
      const rec = JSON.parse(skill.recommendation || '{}');
      if (rec.sentiment === 'positive') {
        positive.push({ ...rec, pattern: skill.pattern, confidence: skill.confidence });
      } else if (rec.sentiment === 'negative') {
        negative.push({ ...rec, pattern: skill.pattern, confidence: skill.confidence });
      }
    } catch {}
  }

  const reasoning = [];
  if (positive.length) reasoning.push('Prefer: ' + positive.map(p => p.action).join(', '));
  if (negative.length) reasoning.push('Avoid: ' + negative.map(n => n.action).join(', '));
  if (!positive.length && !negative.length) reasoning.push('No strong preferences yet.');

  return { recommendations: [...positive, ...negative], reasoning: reasoning.join('. ') };
}

module.exports = {
  loadSkills,
  applySkills,
  recordObservation,
  learnFromScore,
  explain,
  decide,
};
