// executive-loop.js — The meta-OODA loop that governs autoresearch instances
//
// This is the "executive function" — it sits above individual autoresearch
// agents and makes portfolio-level decisions:
//
//   OBSERVE: Read hub for all instance results, compute goal progress
//   ORIENT:  LLM analyzes the portfolio, identifies opportunities/stalls
//   DECIDE:  LLM recommends actions (spawn, kill, redirect, combine, escalate)
//   ACT:     Execute decisions via the instance manager
//
// The executive runs on a slower cadence than individual instances.
// While agents experiment every ~5 minutes, the executive reviews every
// N minutes (configurable, default 15).

const { generateText } = require('./ai');
const { decomposeGoals, redecompose, scoreGoalProgress } = require('./mission');
const { recordObservation, applySkills } = require('./skill-memory');

const EXECUTIVE_ACTIONS = [
  'spawn',      // Start a new research track
  'kill',       // Stop an underperforming instance
  'redirect',   // Change an instance's research direction (rewrite program.md)
  'combine',    // Merge insights from two instances into a new one
  'escalate',   // All instances stalled — re-decompose goals from scratch
  'celebrate',  // A goal was reached — log it and move on
  'hold',       // Everything is on track, do nothing
];

/**
 * Run the executive OODA loop.
 *
 * @param {object} config — executive configuration
 * @param {object} hub — Hub instance
 * @param {object} instanceManager — InstanceManager instance
 * @param {object} [options]
 * @param {number} [options.intervalMinutes=15] — how often the executive reviews
 * @param {number} [options.maxCycles=50] — max executive cycles
 * @param {function} [options.onCycle] — callback after each cycle
 */
async function runExecutiveLoop(config, hub, instanceManager, options = {}) {
  const {
    intervalMinutes = 15,
    maxCycles = 50,
    onCycle,
  } = options;

  console.log(`
╔══════════════════════════════════════════════════════════════════════╗
║  OODA EXECUTIVE — ${(config.name || 'Research Portfolio').padEnd(47)}║
║                                                                      ║
║  Goals: ${String(config.goals.length).padEnd(3)}| Max instances: ${String(config.maxConcurrentInstances || 4).padEnd(3)}| Cycle: ${String(intervalMinutes).padEnd(3)}min         ║
║  Built on: autoresearch (github.com/karpathy/autoresearch)           ║
╚══════════════════════════════════════════════════════════════════════╝
`);

  const state = {
    cycle: 0,
    startedAt: Date.now(),
    goalsReached: [],
    totalExperiments: 0,
    trackGenerations: 1,
  };

  // ── PHASE 0: Initial mission decomposition ──────────────────────────
  console.log('[EXECUTIVE] Decomposing goals into research tracks...');
  let tracks = await decomposeGoals(config);

  if (tracks.length === 0) {
    console.log('[EXECUTIVE] No tracks generated. Check your config.');
    return state;
  }

  console.log(`[EXECUTIVE] ${tracks.length} research tracks planned:`);
  for (const t of tracks) {
    console.log(`  [${t.priority || '?'}] ${t.id}: ${t.description?.substring(0, 80)}`);
  }

  // ── PHASE 1: Spawn initial instances ────────────────────────────────
  console.log('\n[EXECUTIVE] Spawning initial autoresearch instances...');
  const maxInitial = config.maxConcurrentInstances || 4;
  const sortedTracks = [...tracks].sort((a, b) => {
    const pri = { critical: 0, high: 1, medium: 2, low: 3 };
    return (pri[a.priority] || 2) - (pri[b.priority] || 2);
  });

  for (const track of sortedTracks.slice(0, maxInitial)) {
    await instanceManager.spawn(track, {
      crossInstanceInsights: [],
      learnedPatterns: [],
      failedApproaches: [],
    });
  }

  // ── PHASE 2: Executive OODA loop ───────────────────────────────────
  for (let cycle = 1; cycle <= maxCycles; cycle++) {
    state.cycle = cycle;

    console.log(`\n${'═'.repeat(70)}`);
    console.log(`  EXECUTIVE CYCLE ${cycle}/${maxCycles} | Runtime: ${Math.round((Date.now() - state.startedAt) / 60000)}min`);
    console.log(`${'═'.repeat(70)}`);

    // Wait for instances to run experiments
    await new Promise(r => setTimeout(r, intervalMinutes * 60 * 1000));

    // ── OBSERVE ──────────────────────────────────────────────────────
    console.log('\n[OBSERVE] Gathering results from all instances...');
    const hubSnapshot = hub.snapshot();
    const instanceStatus = instanceManager.status();
    const goalProgress = scoreGoalProgress(config.goals, hubSnapshot);

    // Log observations
    for (const inst of instanceStatus.instances) {
      console.log(`  ${inst.id}: ${inst.experiments} experiments, best=${inst.bestMetric}, plateau=${inst.plateau}`);
    }
    for (const gp of goalProgress) {
      console.log(`  Goal ${gp.goalId}: ${(gp.progress * 100).toFixed(1)}% → target (current: ${gp.current})`);
    }

    // Count total experiments
    state.totalExperiments = instanceStatus.instances.reduce((sum, i) => sum + i.experiments, 0);

    // Check if any goals reached
    for (const gp of goalProgress) {
      if (gp.progress >= 1.0 && !state.goalsReached.includes(gp.goalId)) {
        state.goalsReached.push(gp.goalId);
        console.log(`  >>> GOAL REACHED: ${gp.goalId} <<<`);
        hub.post('executive', { action: 'celebrate', goalId: gp.goalId });
      }
    }

    // If all goals reached, we're done
    if (state.goalsReached.length === config.goals.length) {
      console.log('\n[EXECUTIVE] ALL GOALS REACHED. Mission complete.');
      break;
    }

    // ── ORIENT ───────────────────────────────────────────────────────
    console.log('\n[ORIENT] Analyzing portfolio performance...');

    const allPlateaued = instanceStatus.instances.every(i => i.plateau);
    const crossInsights = instanceManager.getCrossInstanceInsights();

    const orientResult = await orient(config, hubSnapshot, instanceStatus, goalProgress, crossInsights, state);
    console.log(`  Assessment: ${orientResult.assessment}`);
    if (orientResult.opportunities.length > 0) {
      console.log(`  Opportunities: ${orientResult.opportunities.join('; ')}`);
    }

    // ── DECIDE ───────────────────────────────────────────────────────
    console.log('\n[DECIDE] Determining executive actions...');

    let decisions;
    if (allPlateaued && instanceStatus.running > 0) {
      console.log('  All instances plateaued — triggering re-decomposition');
      decisions = [{ action: 'escalate', reason: 'all instances plateaued' }];
    } else {
      decisions = await decide(config, orientResult, hubSnapshot, instanceStatus, goalProgress, state);
    }

    for (const d of decisions) {
      console.log(`  → ${d.action}: ${d.reason || d.instanceId || d.trackId || ''}`);
    }

    // ── ACT ──────────────────────────────────────────────────────────
    console.log('\n[ACT] Executing decisions...');

    for (const decision of decisions) {
      await executeDecision(decision, config, hub, instanceManager, tracks, crossInsights, state);
    }

    // Log cycle to hub
    hub.post('executive', {
      cycle,
      instanceStatus: instanceStatus.instances.map(i => ({ id: i.id, experiments: i.experiments, best: i.bestMetric })),
      goalProgress: goalProgress.map(g => ({ id: g.goalId, progress: g.progress })),
      decisions: decisions.map(d => ({ action: d.action, target: d.instanceId || d.trackId })),
    });

    // Record learned patterns
    for (const insight of crossInsights) {
      recordObservation({
        domain: 'executive',
        pattern: insight.insight,
        source: 'autoresearch',
      });
    }

    if (onCycle) onCycle(state);
  }

  // ── Final report ───────────────────────────────────────────────────
  printExecutiveReport(config, state, hub);
  instanceManager.killAll('executive loop complete');

  return state;
}

// ═══════════════════════════════════════════════════════════════════════
// ORIENT — LLM-powered portfolio analysis
// ═══════════════════════════════════════════════════════════════════════
async function orient(config, hubSnapshot, instanceStatus, goalProgress, crossInsights, state) {
  const prompt = `You are the chief research officer reviewing a portfolio of parallel autoresearch instances.

BUSINESS GOALS:
${config.goals.map(g => `- ${g.id}: ${g.description || g.metric} (current: ${g.current}, target: ${g.target}, weight: ${g.weight})`).join('\n')}

GOAL PROGRESS:
${goalProgress.map(gp => `- ${gp.goalId}: ${(gp.progress * 100).toFixed(1)}% toward target (current: ${gp.current}, target: ${gp.target})`).join('\n')}

RUNNING INSTANCES (each is an autoresearch loop):
${instanceStatus.instances.map(i =>
  `- ${i.id}: ${i.experiments} experiments, best metric=${i.bestMetric}, plateaued=${i.plateau}, keep_rate=${i.keepRate}, runtime=${i.runtimeMinutes}min, priority=${i.priority}`
).join('\n')}

CROSS-INSTANCE INSIGHTS:
${crossInsights.map(i => `- [${i.source}] ${i.insight}`).join('\n') || 'None yet'}

RECENT HUB DISCUSSION:
${(hubSnapshot.channels?.discussion || []).slice(-5).map(m => `- [${m.author}] ${m.text}`).join('\n') || 'None'}

CYCLE: ${state.cycle} | TOTAL EXPERIMENTS: ${state.totalExperiments} | TRACK GENERATION: ${state.trackGenerations}

Analyze the portfolio and provide:
1. Overall assessment (1-2 sentences)
2. Which instances are performing well vs poorly
3. Opportunities for cross-pollination
4. Whether any instances should be killed, redirected, or new ones spawned

Return JSON:
{
  "assessment": "1-2 sentence portfolio assessment",
  "performers": {
    "strong": ["instance-ids doing well"],
    "weak": ["instance-ids struggling"],
    "plateaued": ["instance-ids that have stalled"]
  },
  "opportunities": ["cross-pollination or strategic opportunities"],
  "urgency": "low" | "medium" | "high" | "critical"
}`;

  const raw = await generateText(
    'You are a research portfolio manager analyzing parallel optimization tracks. Return ONLY valid JSON.',
    applySkills(prompt, { domain: 'executive' }),
    { temperature: 0.3, json: true, maxTokens: 2000 }
  );

  try { return JSON.parse(raw); }
  catch { return { assessment: 'Analysis failed', performers: {}, opportunities: [], urgency: 'medium' }; }
}

// ═══════════════════════════════════════════════════════════════════════
// DECIDE — LLM-powered action selection
// ═══════════════════════════════════════════════════════════════════════
async function decide(config, orientation, hubSnapshot, instanceStatus, goalProgress, state) {
  const prompt = `You are the executive decision-maker for a portfolio of autoresearch instances.

PORTFOLIO ASSESSMENT:
${orientation.assessment}

STRONG PERFORMERS: ${(orientation.performers?.strong || []).join(', ') || 'None'}
WEAK PERFORMERS: ${(orientation.performers?.weak || []).join(', ') || 'None'}
PLATEAUED: ${(orientation.performers?.plateaued || []).join(', ') || 'None'}
OPPORTUNITIES: ${(orientation.opportunities || []).join('; ') || 'None'}
URGENCY: ${orientation.urgency || 'medium'}

RUNNING: ${instanceStatus.running}/${instanceStatus.capacity} instances
GOALS REACHED: ${state.goalsReached.length}/${config.goals.length}

AVAILABLE ACTIONS:
- spawn: Start a new research track (provide track config)
- kill: Stop an underperforming instance (provide instanceId + reason)
- redirect: Change an instance's focus (provide instanceId + newApproach)
- combine: Merge insights from two instances (provide source IDs + approach)
- hold: Do nothing — everything is on track

Rules:
1. Don't kill ALL instances — keep at least one running
2. Kill+spawn is better than redirect when an instance is deeply plateaued
3. Redirect when an instance is slightly off-track but still productive
4. Spawn new tracks when capacity allows and opportunities exist
5. Hold when things are progressing well
6. Prefer FEWER actions (1-3 per cycle)

Return JSON:
{
  "reasoning": "1-2 sentences on decision rationale",
  "actions": [
    {
      "action": "kill|spawn|redirect|combine|hold",
      "instanceId": "for kill/redirect",
      "reason": "why this action",
      "newApproach": "for redirect — new research direction",
      "trackConfig": {
        "id": "for spawn — new track id",
        "name": "track name",
        "description": "what to optimize",
        "approach": "how to approach it"
      }
    }
  ]
}`;

  const raw = await generateText(
    'You are a research portfolio manager making resource allocation decisions. Return ONLY valid JSON.',
    prompt,
    { temperature: 0.4, json: true, maxTokens: 3000 }
  );

  try {
    const parsed = JSON.parse(raw);
    console.log(`  Reasoning: ${parsed.reasoning}`);
    return parsed.actions || [];
  } catch {
    return [{ action: 'hold', reason: 'decision parse failed' }];
  }
}

// ═══════════════════════════════════════════════════════════════════════
// ACT — Execute a decision
// ═══════════════════════════════════════════════════════════════════════
async function executeDecision(decision, config, hub, instanceManager, tracks, crossInsights, state) {
  switch (decision.action) {
    case 'kill':
      if (decision.instanceId) {
        instanceManager.kill(decision.instanceId, decision.reason);
      }
      break;

    case 'spawn':
      if (decision.trackConfig) {
        await instanceManager.spawn(decision.trackConfig, {
          crossInstanceInsights: crossInsights,
          learnedPatterns: [],
          failedApproaches: [],
        });
      }
      break;

    case 'redirect':
      if (decision.instanceId && decision.newApproach) {
        await instanceManager.steer(decision.instanceId, decision.newApproach, {
          crossInstanceInsights: crossInsights,
        });
      }
      break;

    case 'combine': {
      const sources = decision.sourceInstances || [];
      const combined = crossInsights.filter(i => sources.includes(i.source));
      const newTrack = {
        id: `combined-${Date.now()}`,
        name: `Combined: ${sources.join(' + ')}`,
        description: decision.newApproach || 'Combined track from cross-pollination',
        approach: decision.newApproach,
        ...decision.trackConfig,
      };
      await instanceManager.spawn(newTrack, {
        crossInstanceInsights: combined,
      });
      break;
    }

    case 'escalate': {
      console.log('  [ESCALATE] All tracks plateaued — re-decomposing goals...');
      const hubSnapshot = hub.snapshot();
      const newTracks = await redecompose(config, hubSnapshot, tracks);
      state.trackGenerations++;

      if (newTracks.length > 0) {
        // Kill all current instances
        instanceManager.killAll('re-decomposition');
        // Wait for processes to die
        await new Promise(r => setTimeout(r, 2000));
        // Spawn new tracks
        for (const track of newTracks.slice(0, config.maxConcurrentInstances || 4)) {
          await instanceManager.spawn(track, {
            crossInstanceInsights: crossInsights,
            failedApproaches: tracks.map(t => t.approach).filter(Boolean),
          });
        }
        tracks.length = 0;
        tracks.push(...newTracks);
      } else {
        console.log('  [ESCALATE] Re-decomposition yielded no new tracks. Holding.');
      }
      break;
    }

    case 'celebrate':
      hub.post('executive', {
        action: 'celebrate',
        goalId: decision.goalId,
        message: `Goal ${decision.goalId} reached!`,
      });
      break;

    case 'hold':
    default:
      console.log('  [HOLD] No action needed this cycle.');
      break;
  }
}

// ═══════════════════════════════════════════════════════════════════════
// REPORT
// ═══════════════════════════════════════════════════════════════════════
function printExecutiveReport(config, state, hub) {
  const runtime = Math.round((Date.now() - state.startedAt) / 60000);

  console.log(`\n${'═'.repeat(70)}`);
  console.log(`  EXECUTIVE REPORT — ${config.name || 'Research Portfolio'}`);
  console.log(`${'═'.repeat(70)}`);
  console.log(`  Runtime:           ${runtime} minutes`);
  console.log(`  Executive cycles:  ${state.cycle}`);
  console.log(`  Total experiments: ${state.totalExperiments}`);
  console.log(`  Track generations: ${state.trackGenerations}`);
  console.log(`  Goals reached:     ${state.goalsReached.length}/${config.goals.length}`);

  if (state.goalsReached.length > 0) {
    console.log(`  Reached: ${state.goalsReached.join(', ')}`);
  }

  const snapshot = hub.snapshot();
  console.log(`\n  Instance Results:`);
  for (const inst of snapshot.instances) {
    const results = inst.recentResults || [];
    console.log(`    ${inst.id}: ${inst.status} | ${results.length} logged results | best: ${inst.bestMetric || 'N/A'}`);
  }

  // Save report
  const report = {
    config: config.name,
    date: new Date().toISOString(),
    runtime,
    cycles: state.cycle,
    totalExperiments: state.totalExperiments,
    trackGenerations: state.trackGenerations,
    goalsReached: state.goalsReached,
    instances: snapshot.instances,
  };

  const _fs = require('fs');
  const _path = require('path');
  const reportPath = _path.join(hub.hubDir, 'executive-report.json');
  _fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\n  Report saved: ${reportPath}`);
}

module.exports = { runExecutiveLoop, EXECUTIVE_ACTIONS };
