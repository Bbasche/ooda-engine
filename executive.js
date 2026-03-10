#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// OODA EXECUTIVE — Higher-Order Harness for Autoresearch
// ═══════════════════════════════════════════════════════════════════════════
//
// The executive layer that sits ABOVE autoresearch instances.
// It translates business goals into parallel research tracks, spawns
// autoresearch agents, monitors their progress, and makes portfolio-level
// decisions: kill underperformers, redirect stalled tracks, cross-pollinate
// insights, and escalate when everything plateaus.
//
// Built on: github.com/karpathy/autoresearch
//
// Where autoresearch optimizes ONE file against ONE metric with ONE agent,
// the executive orchestrates MANY autoresearch instances against MANY
// business goals with strategic oversight.
//
// Usage:
//   node executive.js                          # Run with executive.config.js
//   node executive.js --config=my-exec.js      # Custom config
//   node executive.js --agent=claude-code      # Specify coding agent
//   node executive.js --dry-run                # Plan without spawning
//   node executive.js --status                 # Show portfolio status
//
// ═══════════════════════════════════════════════════════════════════════════
require('dotenv').config();
const fs = require('fs');
const path = require('path');

// ── Load Config ──────────────────────────────────────────────────────────

const CONFIG_FLAG = process.argv.find(a => a.startsWith('--config='));
const CONFIG_PATH = CONFIG_FLAG
  ? path.resolve(CONFIG_FLAG.split('=')[1])
  : path.join(process.cwd(), 'executive.config.js');

if (!fs.existsSync(CONFIG_PATH)) {
  console.error(`Config not found: ${CONFIG_PATH}`);
  console.error('Create an executive.config.js or pass --config=path/to/config.js');
  console.error('\nSee examples/executive.config.js for a template.');
  process.exit(1);
}

const config = require(CONFIG_PATH);

// Validate
const REQUIRED = ['name', 'goals'];
for (const key of REQUIRED) {
  if (!config[key]) {
    console.error(`Missing required config field: ${key}`);
    process.exit(1);
  }
}

if (!Array.isArray(config.goals) || config.goals.length === 0) {
  console.error('Config must have at least one goal in the goals array');
  process.exit(1);
}

// ── CLI flags ─────────────────────────────────────────────────────────────

const DRY_RUN = process.argv.includes('--dry-run');
const AGENT_FLAG = process.argv.find(a => a.startsWith('--agent='));
const AGENT_COMMAND = AGENT_FLAG ? AGENT_FLAG.split('=')[1] : config.agentCommand || null;

// ── Imports ───────────────────────────────────────────────────────────────

const { Hub } = require('./lib/hub');
const { InstanceManager } = require('./lib/instance-manager');
const { runExecutiveLoop } = require('./lib/executive-loop');
const { decomposeGoals } = require('./lib/mission');

// ── Main ──────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2).filter(a => !a.startsWith('--'));

  if (process.argv.includes('--help')) {
    console.log(`
OODA EXECUTIVE — Higher-Order Harness for Autoresearch

Translates business goals into parallel autoresearch instances,
monitors their progress, and makes portfolio-level decisions.

Built on: github.com/karpathy/autoresearch

Usage:
  node executive.js                          Run with executive.config.js
  node executive.js --config=my-exec.js      Custom config
  node executive.js --agent=claude-code      Specify coding agent
  node executive.js --dry-run                Plan tracks without spawning
  node executive.js --status                 Show portfolio status
  node executive.js --interval=15            Executive review interval (min)

Config Structure:
  {
    name: 'My Portfolio',
    goals: [{ id, metric, current, target, weight, description }],
    tracks: [{ id, name, description, ... }],          // optional pre-defined tracks
    agentCommand: 'claude-code',                        // coding agent CLI
    maxConcurrentInstances: 4,
    experimentBudgetMinutes: 5,
  }

The executive controls autoresearch by:
  1. Generating program.md files (research directives)
  2. Selecting which git commits to branch from
  3. Posting to #discussion channels
  4. Reading results.tsv for metrics
  5. Killing/restarting agents when they plateau
`);
    return;
  }

  // ── Dry run: just decompose goals and show tracks ───────────────────

  if (DRY_RUN) {
    console.log('\n[DRY RUN] Decomposing goals into research tracks...\n');

    const tracks = await decomposeGoals(config);
    if (tracks.length === 0) {
      console.log('No tracks generated. Check your goals configuration.');
      return;
    }

    console.log(`${tracks.length} research tracks planned:\n`);
    for (const t of tracks) {
      console.log(`  [${(t.priority || 'medium').padEnd(8)}] ${t.id}`);
      console.log(`    ${t.name || t.description}`);
      if (t.metric) console.log(`    Metric: ${t.metric} (${t.metricDirection || 'lower'} is better)`);
      if (t.approach) console.log(`    Approach: ${t.approach.substring(0, 100)}`);
      if (t.files) console.log(`    Files: ${t.files.join(', ')}`);
      console.log();
    }

    console.log('Run without --dry-run to spawn autoresearch instances.');
    return;
  }

  // ── Status: show current portfolio ──────────────────────────────────

  if (process.argv.includes('--status')) {
    const hubDir = config.hubDir || path.join(process.cwd(), '.executive', '_hub');
    if (!fs.existsSync(hubDir)) {
      console.log('No executive session found. Run the executive first.');
      return;
    }
    const hub = new Hub(hubDir);
    const snapshot = hub.snapshot();

    console.log(`\nExecutive Portfolio Status\n${'─'.repeat(40)}`);
    console.log(`Instances: ${snapshot.instances.length}`);
    for (const inst of snapshot.instances) {
      const results = inst.recentResults || [];
      console.log(`\n  ${inst.id} (${inst.status})`);
      console.log(`    ${inst.name || inst.description || ''}`);
      console.log(`    Results: ${results.length} | Best: ${inst.bestMetric || 'N/A'}`);
      if (results.length > 0) {
        const latest = results[results.length - 1];
        console.log(`    Latest: ${JSON.stringify(latest).substring(0, 100)}`);
      }
    }

    if (snapshot.channels.executive.length > 0) {
      console.log(`\nRecent Executive Actions:`);
      for (const msg of snapshot.channels.executive.slice(-5)) {
        console.log(`  [${msg.timestamp?.slice(11, 19)}] ${msg.action || JSON.stringify(msg).substring(0, 80)}`);
      }
    }
    return;
  }

  // ── Full run ────────────────────────────────────────────────────────

  const hubDir = config.hubDir || path.join(process.cwd(), '.executive', '_hub');
  const hub = new Hub(hubDir);

  const instanceManager = new InstanceManager(hub, {
    maxConcurrent: config.maxConcurrentInstances || 4,
    workDir: config.workDir || process.cwd(),
    agentCommand: AGENT_COMMAND,
  });

  // Wire up events
  instanceManager.on('improvement', ({ instanceId, metric }) => {
    console.log(`  >>> [${instanceId}] New best: ${metric}`);
  });

  instanceManager.on('plateau', ({ instanceId }) => {
    console.log(`  --- [${instanceId}] Plateaued`);
  });

  // Handle graceful shutdown
  process.on('SIGINT', () => {
    console.log('\n[EXECUTIVE] Shutting down...');
    instanceManager.killAll('user interrupt');
    process.exit(0);
  });

  const intervalFlag = process.argv.find(a => a.startsWith('--interval='));
  const intervalMinutes = intervalFlag ? parseInt(intervalFlag.split('=')[1]) : (config.intervalMinutes || 15);

  // Run the executive loop
  const result = await runExecutiveLoop(config, hub, instanceManager, {
    intervalMinutes,
    maxCycles: config.maxCycles || 50,
  });

  console.log(`\n[EXECUTIVE] Done. ${result.totalExperiments} total experiments across ${result.cycle} cycles.`);
  process.exit(0);
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
