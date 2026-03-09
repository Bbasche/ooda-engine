// reviewer-example.js — Example of using the review panel standalone
//
// The reviewer can be used independently of the OODA loop for QA scoring.

const { createReviewPanel } = require('../lib/reviewer');

// Define your reviewer agents
const reviewers = [
  {
    name: 'Creative Director',
    buildPrompt: (artifact) => `You are an elite Creative Director reviewing a landing page.
Score from 1-10 and list issues.

Check:
- Is the headline compelling and specific?
- Do CTAs create urgency?
- Does the messaging feel custom, not templated?

SCORING (be strict — average pages score 5-6):
- 1-3: Poor, multiple serious issues
- 4-5: Below average
- 6: Acceptable but bland
- 7: Good quality
- 8-9: Very good to exceptional

Respond with ONLY valid JSON: { "score": 8, "issues": ["headline is generic"] }`,
  },
  {
    name: 'Frontend Expert',
    buildPrompt: (artifact) => `You are a Frontend Expert reviewing a page for technical quality.
Score from 1-10 and list issues.

Check:
- SEO meta tags present and correct length?
- Accessibility attributes (aria-*, alt text)?
- Performance (lazy loading, preconnect)?
- Valid HTML structure?

Respond with ONLY valid JSON: { "score": 8, "issues": ["missing alt text on images"] }`,
  },
];

// Optional: deterministic checks that run before AI reviewers
const deterministicChecks = [
  (artifact) => {
    if (!artifact.title || artifact.title.length < 5) {
      return 'Title is missing or too short';
    }
  },
  (artifact) => {
    const issues = [];
    if (artifact.headline && artifact.headline.length > 60) {
      issues.push(`Headline is ${artifact.headline.length} chars — may overflow on mobile`);
    }
    return issues.length > 0 ? issues : null;
  },
];

// Create the panel
const review = createReviewPanel(reviewers, {
  passThreshold: 6,
  deterministicChecks,
});

// Use it
async function main() {
  const artifact = {
    title: 'Acme SaaS - Ship Faster',
    headline: 'Stop wasting time on infrastructure',
    services: ['API Gateway', 'Auth', 'Database'],
  };

  const result = await review(artifact);
  console.log('\nResult:', JSON.stringify(result, null, 2));
}

main().catch(console.error);
