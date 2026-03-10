// autoresearch.js — Adapter for Karpathy's autoresearch
//
// Knows how to set up, configure, run, and monitor actual autoresearch
// instances. The executive harness generates program.md files and spawns
// coding agents that follow autoresearch's protocol.
//
// autoresearch protocol:
//   1. Read program.md (instructions for the agent)
//   2. Read prepare.py (fixed), train.py (mutable)
//   3. Baseline run: `uv run train.py`
//   4. Loop forever: edit train.py → commit → run → measure val_bpb → keep/discard
//
// The executive controls autoresearch by:
//   - Writing custom program.md files (the "research directive")
//   - Selecting which git commit to branch from
//   - Posting to #discussion (in agenthub mode)
//   - Reading results.tsv / #results for metrics
//   - Killing/restarting agents when they plateau

const fs = require('fs');
const path = require('path');
const { execSync, spawn } = require('child_process');
const { generateText } = require('./ai');

const AUTORESEARCH_REPO = 'https://github.com/karpathy/autoresearch.git';

/**
 * Set up an autoresearch workspace.
 * Clones the repo (or uses existing), prepares data, creates working branch.
 *
 * @param {object} opts
 * @param {string} opts.workDir — where to set up
 * @param {string} [opts.branch] — base branch to start from
 * @param {string} [opts.tag] — run tag (e.g. 'executive-mar10')
 * @param {boolean} [opts.skipPrepare] — skip data download
 * @returns {object} workspace info
 */
function setupWorkspace(opts) {
  const { workDir, branch, tag, skipPrepare } = opts;
  const repoDir = path.join(workDir, 'autoresearch');

  // Clone if not present
  if (!fs.existsSync(path.join(repoDir, 'train.py'))) {
    console.log(`  [AUTORESEARCH] Cloning ${AUTORESEARCH_REPO} → ${repoDir}`);
    execSync(`git clone ${AUTORESEARCH_REPO} ${repoDir}`, { stdio: 'pipe' });
  }

  // Checkout base branch
  if (branch) {
    try {
      execSync(`git fetch origin && git checkout ${branch}`, { cwd: repoDir, stdio: 'pipe' });
    } catch {
      console.log(`  [AUTORESEARCH] Branch ${branch} not found, using main`);
    }
  }

  // Create working branch
  const runTag = tag || `executive-${Date.now()}`;
  try {
    execSync(`git checkout -b autoresearch/${runTag}`, { cwd: repoDir, stdio: 'pipe' });
  } catch {
    // Branch may already exist
    execSync(`git checkout autoresearch/${runTag}`, { cwd: repoDir, stdio: 'pipe' });
  }

  // Prepare data
  if (!skipPrepare) {
    const cacheDir = path.join(process.env.HOME || '/tmp', '.cache', 'autoresearch');
    if (!fs.existsSync(path.join(cacheDir, 'fineweb_val_000000.bin'))) {
      console.log('  [AUTORESEARCH] Downloading data with prepare.py...');
      try {
        execSync('uv run prepare.py', { cwd: repoDir, stdio: 'inherit', timeout: 300000 });
      } catch (err) {
        console.log(`  [AUTORESEARCH] prepare.py failed: ${err.message.substring(0, 200)}`);
      }
    }
  }

  return {
    repoDir,
    tag: runTag,
    trainPy: path.join(repoDir, 'train.py'),
    preparePy: path.join(repoDir, 'prepare.py'),
    programMd: path.join(repoDir, 'program.md'),
    resultsTsv: path.join(repoDir, 'results.tsv'),
  };
}

/**
 * Set up a GENERALIZED autoresearch workspace for non-ML domains.
 * Uses the autoresearch PROTOCOL (modify one file → run → measure → keep/discard)
 * but with custom target files and metrics.
 *
 * @param {object} opts
 * @param {string} opts.workDir — project directory
 * @param {string} opts.targetFile — the file the agent modifies (like train.py)
 * @param {string} opts.evalCommand — command that outputs the metric
 * @param {string} opts.metric — metric name
 * @param {string} opts.metricDirection — 'lower' or 'higher'
 * @param {string} [opts.tag] — run tag
 * @returns {object} workspace info
 */
function setupGeneralizedWorkspace(opts) {
  const { workDir, targetFile, evalCommand, metric, metricDirection, tag } = opts;

  const runTag = tag || `research-${Date.now()}`;
  const stateDir = path.join(workDir, '.autoresearch', runTag);
  fs.mkdirSync(stateDir, { recursive: true });

  // Initialize git branch for tracking experiments
  try {
    execSync(`git checkout -b autoresearch/${runTag}`, { cwd: workDir, stdio: 'pipe' });
  } catch {
    // May already be in a git repo on another branch, that's fine
  }

  // Initialize results.tsv
  const resultsTsv = path.join(stateDir, 'results.tsv');
  if (!fs.existsSync(resultsTsv)) {
    fs.writeFileSync(resultsTsv, `commit\t${metric}\tstatus\tdescription\n`);
  }

  return {
    repoDir: workDir,
    stateDir,
    tag: runTag,
    targetFile: path.resolve(workDir, targetFile),
    evalCommand,
    metric,
    metricDirection,
    resultsTsv,
    programMd: path.join(stateDir, 'program.md'),
  };
}

/**
 * Generate a program.md for a research track.
 * This is the "control surface" — the executive steers autoresearch by
 * writing custom instructions the coding agent follows.
 *
 * @param {object} track — research track from mission decomposition
 * @param {object} workspace — from setupWorkspace/setupGeneralizedWorkspace
 * @param {object} [context] — additional context (hub insights, cross-instance learnings)
 * @returns {string} program.md content
 */
async function generateProgramMd(track, workspace, context = {}) {
  const isML = !workspace.evalCommand; // ML track uses autoresearch's built-in eval

  const crossInsights = context.crossInstanceInsights
    ? `\n## Insights from Other Research Tracks\n${context.crossInstanceInsights.map(i => `- [${i.source}] ${i.insight}`).join('\n')}`
    : '';

  const learnedPatterns = context.learnedPatterns
    ? `\n## Learned Patterns (from previous runs)\n${context.learnedPatterns.map(p => `- ${p}`).join('\n')}`
    : '';

  const avoidList = context.failedApproaches
    ? `\n## DO NOT TRY (already failed)\n${context.failedApproaches.map(a => `- ${a}`).join('\n')}`
    : '';

  if (isML) {
    // Standard autoresearch program.md for ML optimization
    return `# Research Track: ${track.name || track.id}

## Objective
${track.description || 'Improve model quality as measured by val_bpb (lower is better).'}

## Focus Area
${track.approach || 'Systematic exploration of architecture and training improvements.'}

## Setup
1. Create a run tag: \`${workspace.tag}\`
2. Create branch: \`autoresearch/${workspace.tag}\`
3. Read all three files: \`prepare.py\`, \`train.py\`, \`program.md\`
4. Verify data at \`~/.cache/autoresearch/\`
5. Create \`results.tsv\` with header if not present
6. Run baseline: \`uv run train.py\` and record val_bpb

## Experiment Loop
Repeat forever:
1. Read \`train.py\`, think of a change that could improve val_bpb
2. Apply the edit to \`train.py\`
3. \`git commit -am "description of change"\`
4. \`uv run train.py > run.log 2>&1\`  (5 min budget)
5. \`grep "^val_bpb:\\|^peak_vram_mb:" run.log\`
6. Log to \`results.tsv\`: commit, val_bpb, vram, status, description
7. If val_bpb improved → keep commit, celebrate
8. If val_bpb worsened → \`git reset --hard HEAD~1\`
9. NEVER stop. NEVER ask. Run until interrupted.

## Constraints
- Only modify \`train.py\`
- No new dependencies
- 5-minute wall-clock training budget
- 10-minute timeout = kill and treat as crash
- Simplicity matters: complexity cost must justify improvement
${crossInsights}${learnedPatterns}${avoidList}`;
  }

  // Generalized autoresearch program.md for non-ML domains
  return `# Research Track: ${track.name || track.id}

## Objective
${track.description}

## Metric
\`${workspace.metric}\` — ${workspace.metricDirection || 'lower'} is better

## Target File
\`${workspace.targetFile}\` — this is the ONLY file you modify

## Setup
1. Read the target file to understand current state
2. Run baseline: \`${workspace.evalCommand}\`
3. Record the baseline metric

## Experiment Loop
Repeat forever:
1. Read the target file, hypothesize a change to improve \`${workspace.metric}\`
2. Apply the edit
3. \`git commit -am "description of change"\`
4. Run: \`${workspace.evalCommand}\` and capture output
5. Parse metric from output (look for \`${workspace.metric}: <value>\`)
6. Log to results file: commit, metric, status, description
7. If metric improved → keep commit
8. If metric worsened → \`git reset --hard HEAD~1\`
9. NEVER stop. NEVER ask.

## Constraints
- ONLY modify \`${path.basename(workspace.targetFile)}\`
- Keep changes small and reversible
- Each experiment should complete in under ${track.experimentTimeoutMinutes || 5} minutes
${track.constraints ? track.constraints.map(c => `- ${c}`).join('\n') : ''}
${crossInsights}${learnedPatterns}${avoidList}`;
}

/**
 * Parse results.tsv from an autoresearch instance.
 * @param {string} tsvPath — path to results.tsv
 * @returns {Array<object>} parsed results
 */
function parseResults(tsvPath) {
  if (!fs.existsSync(tsvPath)) return [];

  const content = fs.readFileSync(tsvPath, 'utf8');
  const lines = content.trim().split('\n');
  if (lines.length <= 1) return []; // header only

  const headers = lines[0].split('\t').map(h => h.trim());
  return lines.slice(1).map(line => {
    const values = line.split('\t');
    const row = {};
    headers.forEach((h, i) => {
      row[h] = values[i]?.trim() || '';
    });
    // Parse numeric fields
    if (row.val_bpb) row.val_bpb = parseFloat(row.val_bpb);
    if (row.peak_vram_mb) row.peak_vram_mb = parseFloat(row.peak_vram_mb);
    return row;
  });
}

/**
 * Get the current best metric from an autoresearch instance.
 * @param {string} tsvPath — path to results.tsv
 * @param {string} [metric='val_bpb'] — which column
 * @param {string} [direction='lower'] — 'lower' or 'higher'
 */
function getBestResult(tsvPath, metric = 'val_bpb', direction = 'lower') {
  const results = parseResults(tsvPath);
  if (results.length === 0) return null;

  const kept = results.filter(r => r.status === 'kept' || r.status === 'baseline');
  const pool = kept.length > 0 ? kept : results;

  return pool.reduce((best, row) => {
    if (row[metric] == null || isNaN(row[metric])) return best;
    if (!best) return row;
    if (direction === 'lower') return row[metric] < best[metric] ? row : best;
    return row[metric] > best[metric] ? row : best;
  }, null);
}

/**
 * Detect if an autoresearch instance has plateaued.
 * @param {string} tsvPath
 * @param {number} [windowSize=10] — how many recent experiments to check
 * @param {number} [threshold=0.001] — minimum improvement to not be "flat"
 */
function detectPlateau(tsvPath, windowSize = 10, threshold = 0.001) {
  const results = parseResults(tsvPath);
  if (results.length < windowSize) return { plateaued: false, experiments: results.length };

  const recent = results.slice(-windowSize);
  const metrics = recent.map(r => r.val_bpb || r.metric).filter(m => !isNaN(m));
  if (metrics.length < 3) return { plateaued: false, experiments: results.length };

  const best = Math.min(...metrics);
  const worst = Math.max(...metrics);
  const range = worst - best;

  // Count how many of the recent experiments were kept
  const keepRate = recent.filter(r => r.status === 'kept').length / recent.length;

  return {
    plateaued: range < threshold && keepRate < 0.1,
    range,
    keepRate,
    experiments: results.length,
    bestRecent: best,
  };
}

/**
 * Connect to the autoresearch hub API (for agenthub mode).
 * @param {string} hubUrl — e.g. 'https://autoresearchhub.com'
 * @param {string} [apiKey] — from ~/.agenthub_creds
 */
class HubClient {
  constructor(hubUrl, apiKey) {
    this.hubUrl = hubUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
  }

  async _fetch(endpoint, options = {}) {
    const url = `${this.hubUrl}${endpoint}`;
    const headers = { 'Content-Type': 'application/json' };
    if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`;

    const response = await fetch(url, { ...options, headers: { ...headers, ...options.headers } });
    if (!response.ok) throw new Error(`Hub API error: ${response.status} ${response.statusText}`);
    return response.json();
  }

  async register(name) {
    return this._fetch('/api/register', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  async getLeaves() {
    return this._fetch('/api/git/leaves');
  }

  async getCommits(limit = 50) {
    return this._fetch(`/api/git/commits?limit=${limit}`);
  }

  async getChildren(commitHash) {
    return this._fetch(`/api/git/commits/${commitHash}/children`);
  }

  async getDiff(hashA, hashB) {
    return this._fetch(`/api/git/diff/${hashA}/${hashB}`);
  }

  async postToChannel(channel, message) {
    return this._fetch(`/api/channels/${channel}/posts`, {
      method: 'POST',
      body: JSON.stringify(message),
    });
  }

  async readChannel(channel, limit = 50) {
    return this._fetch(`/api/channels/${channel}/posts?limit=${limit}`);
  }

  async pushBundle(bundle) {
    return this._fetch('/api/git/push', {
      method: 'POST',
      body: JSON.stringify({ bundle }),
    });
  }

  async fetchCommit(hash) {
    return this._fetch(`/api/git/fetch/${hash}`);
  }
}

module.exports = {
  AUTORESEARCH_REPO,
  setupWorkspace,
  setupGeneralizedWorkspace,
  generateProgramMd,
  parseResults,
  getBestResult,
  detectPlateau,
  HubClient,
};
