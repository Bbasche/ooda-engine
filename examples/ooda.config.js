// ooda.config.js — Example configuration for ooda-engine
//
// This example shows a website template engine being improved.
// Replace with your own build/score logic.

const path = require('path');

module.exports = {
  // ── Identity ──────────────────────────────────────────────────────────
  name: 'My Template Engine',
  domainContext: 'a website template engine that generates landing pages',

  // ── Engine files that agents can read and modify ──────────────────────
  // Keys are display names, paths are relative to engineDir
  engineFiles: {
    'lib/templates.js': {
      path: 'lib/templates.js',
      role: 'Master layout and page renderer',
    },
    'lib/generator.js': {
      path: 'lib/generator.js',
      role: 'AI content generation prompts',
    },
    'lib/styles.js': {
      path: 'lib/styles.js',
      role: 'CSS/design system helpers',
    },
  },

  // ── Test artifacts to build and score each iteration ──────────────────
  // Each entry is passed to buildCommand(). Can be any shape you want.
  testArtifacts: [
    { id: 'landing-page-saas', template: 'saas', config: { title: 'Acme SaaS' } },
    { id: 'landing-page-agency', template: 'agency', config: { title: 'Design Co' } },
    { id: 'landing-page-ecommerce', template: 'shop', config: { title: 'Cool Store' } },
  ],

  // ── Build command ─────────────────────────────────────────────────────
  // Called for each test artifact. Must return the built output (string, object, etc.)
  // The output is passed to scoreArtifact().
  buildCommand(artifact) {
    // Example: render a template and return the HTML
    const { renderTemplate } = require('./lib/templates');
    return renderTemplate(artifact.template, artifact.config);
  },

  // ── Scoring function ──────────────────────────────────────────────────
  // Called for each built artifact. Return a number (1-10) or an object:
  //   { score: 7.5, signals: ['good CTA', 'lazy loading'], issues: ['no favicon'] }
  scoreArtifact(output, artifact) {
    let score = 0;
    const signals = [];
    const issues = [];

    // Example scoring logic — replace with your own
    if (typeof output === 'string') {
      if (output.length > 5000) { score += 2; signals.push('substantial content'); }
      if (output.includes('<h1')) { score += 1; signals.push('has heading'); }
      if (output.includes('loading="lazy"')) { score += 1; signals.push('lazy loading'); }
      if (output.includes('aria-')) { score += 1; signals.push('accessibility'); }
      if (!output.includes('<meta name="description"')) { issues.push('missing meta description'); }
    }

    // Normalize to 1-10
    const normalized = Math.min(10, Math.max(1, score));
    return { score: normalized, signals, issues };
  },

  // ── Optional: customize critic agents ─────────────────────────────────
  critics: {
    A: {
      name: 'DESIGN-SYS',
      files: ['lib/templates.js', 'lib/styles.js'],
      systemPrompt: 'You are a senior design systems engineer. Return ONLY valid JSON.',
      // buildPrompt: (observations, sourceBlocks) => '...',  // custom prompt builder
    },
    B: {
      name: 'PROMPTS',
      files: ['lib/generator.js'],
      systemPrompt: 'You are a prompt engineering expert. Return ONLY valid JSON.',
    },
    C: {
      name: 'UX',
      systemPrompt: 'You are a UX researcher identifying patterns. Return ONLY valid JSON.',
    },
  },

  // ── Optional settings ─────────────────────────────────────────────────
  // engineDir: __dirname,          // defaults to cwd
  // stateDir: './_ooda',           // where iteration state is saved
  // maxIterations: 100,            // or set OODA_MAX_ITERATIONS env var
  // plateauLimit: 6,               // stop after N iterations with no improvement
  // rateLimitMs: 3500,             // delay between LLM calls
  // regressionThreshold: -0.3,     // rollback if score drops more than this
  // verifyModules: true,           // require() each engine file after edits to check syntax
};
