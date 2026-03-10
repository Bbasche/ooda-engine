// executive.generalized.config.js — Example: Non-ML autoresearch
//
// Shows how the executive harness generalizes autoresearch beyond ML.
// The autoresearch PROTOCOL (modify file → run → measure → keep/discard)
// works for any optimization problem. The executive orchestrates multiple
// such loops toward business goals.

module.exports = {
  name: 'Full-Stack Product Optimization',
  domainContext: 'Optimizing a SaaS product across performance, UX, and conversion',

  goals: [
    {
      id: 'api-latency',
      description: 'Reduce API p95 latency',
      metric: 'p95_ms',
      current: 450,
      target: 100,
      weight: 0.3,
      direction: 'lower',
    },
    {
      id: 'lighthouse',
      description: 'Maximize Lighthouse performance score',
      metric: 'lighthouse_score',
      current: 62,
      target: 95,
      weight: 0.3,
      direction: 'higher',
    },
    {
      id: 'conversion',
      description: 'Improve signup conversion rate',
      metric: 'conversion_pct',
      current: 2.1,
      target: 5.0,
      weight: 0.4,
      direction: 'higher',
    },
  ],

  tracks: [
    {
      id: 'api-perf',
      name: 'API Performance',
      description: 'Optimize API response times by modifying server configuration and query patterns',
      // Generalized autoresearch: specify the target file and eval command
      targetFile: 'src/server/config.ts',
      evalCommand: 'npm run bench:api | grep p95',
      metric: 'p95_ms',
      metricDirection: 'lower',
      relatedGoals: ['api-latency'],
      priority: 'high',
      constraints: [
        'Do not change the API contract (request/response shapes)',
        'Keep all existing tests passing',
      ],
    },
    {
      id: 'frontend-perf',
      name: 'Frontend Performance',
      description: 'Improve Lighthouse score by optimizing bundle size, rendering, and asset loading',
      targetFile: 'src/app/layout.tsx',
      evalCommand: 'npm run lighthouse -- --output=json | node -e "const r=JSON.parse(require(\'fs\').readFileSync(\'/dev/stdin\',\'utf8\')); console.log(\'lighthouse_score:\', r.categories.performance.score * 100)"',
      metric: 'lighthouse_score',
      metricDirection: 'higher',
      relatedGoals: ['lighthouse'],
      priority: 'high',
    },
    {
      id: 'landing-copy',
      name: 'Landing Page Copy',
      description: 'Optimize landing page copy and CTA placement for conversion',
      targetFile: 'src/app/page.tsx',
      evalCommand: 'npm run test:conversion-proxy',
      metric: 'conversion_pct',
      metricDirection: 'higher',
      relatedGoals: ['conversion'],
      priority: 'critical',
    },
  ],

  agentCommand: null,
  maxConcurrentInstances: 3,
  intervalMinutes: 20,
  maxCycles: 30,
};
