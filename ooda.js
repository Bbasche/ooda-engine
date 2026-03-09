#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════════
// OODA ENGINE — Autonomous Code Improvement via Multi-Agent Critique
// ═══════════════════════════════════════════════════════════════════════════
//
// Self-improving loop that makes your codebase better, iteration by iteration.
// Point it at any code that produces scorable output, and it will:
//
//   1. BUILD   — Run your build/render command to produce artifacts
//   2. OBSERVE — Score every artifact (deterministic + AI)
//   3. ORIENT  — 3 critic agents identify systemic patterns
//   4. DECIDE  — Strategist picks top 3 source code changes
//   5. ACT     — Apply edits with safety checks (line-based, max 30 lines)
//   6. VERIFY  — Rebuild, re-score, rollback on regression
//
// Usage:
//   node ooda.js                     # Run with ooda.config.js
//   node ooda.js --config=my.js      # Custom config file
//   node ooda.js --max=20            # Limit iterations
//   node ooda.js --dry-run           # Analyze without modifying files
//   node ooda.js --status            # Show progress
//   node ooda.js --reset             # Reset state (archive old)
//
// ═══════════════════════════════════════════════════════════════════════════
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { generateText } = require('./lib/ai');

// ── Load Config ───────────────────────────────────────────────────────────

const CONFIG_FLAG = process.argv.find(a => a.startsWith('--config='));
const CONFIG_PATH = CONFIG_FLAG
  ? path.resolve(CONFIG_FLAG.split('=')[1])
  : path.join(process.cwd(), 'ooda.config.js');

if (!fs.existsSync(CONFIG_PATH)) {
  console.error(`Config not found: ${CONFIG_PATH}`);
  console.error('Create an ooda.config.js or pass --config=path/to/config.js');
  process.exit(1);
}

const config = require(CONFIG_PATH);

// Validate required config fields
const REQUIRED = ['name', 'engineFiles', 'testArtifacts', 'buildCommand', 'scoreArtifact'];
for (const key of REQUIRED) {
  if (!config[key]) {
    console.error(`Missing required config field: ${key}`);
    process.exit(1);
  }
}

// ── Config Extraction ─────────────────────────────────────────────────────

const ENGINE_DIR = config.engineDir || process.cwd();
const STATE_DIR = config.stateDir || path.join(ENGINE_DIR, '_ooda');
const MAX_ITERATIONS = parseInt(process.env.OODA_MAX_ITERATIONS || config.maxIterations || '100', 10);
const PLATEAU_LIMIT = config.plateauLimit || 6;
const RATE_LIMIT_MS = config.rateLimitMs || 3500;
const DRY_RUN = process.argv.includes('--dry-run');
const REGRESSION_THRESHOLD = config.regressionThreshold || -0.3;

// Engine files the agents can read and modify
const ENGINE_FILES = {};
for (const [name, info] of Object.entries(config.engineFiles)) {
  ENGINE_FILES[name] = {
    path: path.resolve(ENGINE_DIR, info.path || name),
    role: info.role || name,
  };
}

// Test artifacts to build and score
const TEST_ARTIFACTS = config.testArtifacts;

// ── Helpers ───────────────────────────────────────────────────────────────

const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => new Date().toISOString().slice(11, 19);

function log(iter, agent, msg) {
  console.log(`[${now()}] i${String(iter).padStart(3, '0')} [${agent.padEnd(10)}] ${msg}`);
}

function loadState() {
  const f = path.join(STATE_DIR, 'state.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  return { iteration: 0, bestAvgScore: 0, plateau: 0, history: [] };
}

function saveState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(path.join(STATE_DIR, 'state.json'), JSON.stringify(state, null, 2));
}

function readEngineFile(name) {
  const entry = ENGINE_FILES[name];
  if (!entry) return null;
  try {
    return fs.readFileSync(entry.path, 'utf8');
  } catch {
    return null;
  }
}

function readEngineFileTruncated(name, maxLines = 200) {
  const content = readEngineFile(name);
  if (!content) return null;
  const lines = content.split('\n');
  if (lines.length <= maxLines) return content;
  return lines.slice(0, maxLines).join('\n') + `\n// ... truncated (${lines.length - maxLines} more lines)`;
}

function readEngineFileNumbered(name) {
  const content = readEngineFile(name);
  if (!content) return null;
  return content.split('\n').map((line, i) => `${String(i + 1).padStart(4)} | ${line}`).join('\n');
}

// ── Build ─────────────────────────────────────────────────────────────────

function buildArtifacts() {
  const results = [];

  for (const artifact of TEST_ARTIFACTS) {
    try {
      // Clear require cache for engine files so code changes take effect
      for (const entry of Object.values(ENGINE_FILES)) {
        try { delete require.cache[require.resolve(entry.path)]; } catch {}
      }

      // Call user's build function
      const output = config.buildCommand(artifact);
      results.push({ id: artifact.id || artifact, success: true, output, artifact });
    } catch (err) {
      results.push({ id: artifact.id || artifact, success: false, reason: err.message.substring(0, 200) });
    }
  }

  return results;
}

// ═══════════════════════════════════════════════════════════════════════════
// AGENT 1: OBSERVER — Score every artifact
// ═══════════════════════════════════════════════════════════════════════════
async function agentObserve(buildResults, iteration) {
  log(iteration, 'OBSERVE', `Scoring ${buildResults.filter(r => r.success).length} artifacts...`);

  const reports = [];

  for (const result of buildResults) {
    if (!result.success) {
      reports.push({ id: result.id, score: 0, failed: true, reason: result.reason });
      continue;
    }

    // Call user's scoring function
    const scoreResult = config.scoreArtifact(result.output, result.artifact);
    const score = typeof scoreResult === 'number'
      ? { score: scoreResult, signals: [], issues: [] }
      : scoreResult;

    reports.push({
      id: result.id,
      overall: score.score,
      rawScore: score.rawScore || score.score,
      signals: score.signals || [],
      issues: score.issues || [],
    });

    log(iteration, 'OBSERVE', `  ${result.id}: ${score.score}/10${score.signals?.length ? ` [${score.signals.join(', ')}]` : ''}`);
  }

  // Aggregate
  const validScores = reports.filter(r => r.overall).map(r => r.overall);
  const avgScore = validScores.length > 0
    ? parseFloat((validScores.reduce((a, b) => a + b, 0) / validScores.length).toFixed(2))
    : 0;

  // Issue frequency analysis — what repeats across artifacts?
  const allIssues = reports.flatMap(r => r.issues || []);
  const issueFreq = {};
  allIssues.forEach(iss => {
    const key = iss.toLowerCase().trim();
    issueFreq[key] = (issueFreq[key] || 0) + 1;
  });
  const systemicIssues = Object.entries(issueFreq)
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([issue, count]) => `[${count}/${validScores.length} artifacts] ${issue}`);

  log(iteration, 'OBSERVE', `Batch avg: ${avgScore}/10 | Systemic issues: ${systemicIssues.length}`);

  return { reports, avgScore, systemicIssues, allIssues };
}

// ═══════════════════════════════════════════════════════════════════════════
// AGENT 2: CRITIC A — Domain-specific code analysis
// ═══════════════════════════════════════════════════════════════════════════
async function agentCriticA(observations, iteration) {
  const criticConfig = config.critics?.A || {};
  const role = criticConfig.name || 'CODE-CRITIC';
  log(iteration, role, `Auditing code patterns across all artifacts...`);

  // Read source files that critics are most likely to reference
  const filesToRead = criticConfig.files || Object.keys(ENGINE_FILES).slice(0, 3);
  const sourceBlocks = filesToRead.map(name => {
    const content = readEngineFileTruncated(name, 300);
    if (!content) return '';
    return `\n=== ${name} (${ENGINE_FILES[name]?.role || ''}) ===\n\`\`\`javascript\n${content}\n\`\`\``;
  }).join('\n');

  const systemPrompt = criticConfig.systemPrompt
    || 'You are a senior engineer auditing code for systemic quality issues. Return ONLY valid JSON.';

  const userPrompt = criticConfig.buildPrompt
    ? criticConfig.buildPrompt(observations, sourceBlocks)
    : `Analyze this codebase which produces artifacts that are currently scoring ${observations.avgScore}/10 on average.

SYSTEMIC ISSUES FOUND ACROSS ${TEST_ARTIFACTS.length} ARTIFACTS:
${observations.systemicIssues.map(i => `- ${i}`).join('\n') || 'None detected'}

ALL ISSUES:
${observations.allIssues.slice(0, 20).map(i => `- ${i}`).join('\n')}

PER-ARTIFACT SCORES:
${observations.reports.map(r => `${r.id}: ${r.overall || 'N/A'}/10`).join('\n')}

SOURCE CODE:
${sourceBlocks}

Find exactly 5 improvements that would raise quality ACROSS ALL artifacts. Focus on source-code-level changes.

Return JSON:
{
  "critiques": [
    {
      "severity": "critical|high|medium",
      "file": "filename",
      "issue": "Specific problem",
      "fix": "Exact code change needed",
      "expectedScoreGain": 0.5
    }
  ]
}`;

  const raw = await generateText(systemPrompt, userPrompt, {
    temperature: 0.4, json: true, maxTokens: 4000,
  });

  try { return JSON.parse(raw); }
  catch { log(iteration, role, 'Parse failed'); return { critiques: [] }; }
}

// ═══════════════════════════════════════════════════════════════════════════
// AGENT 3: CRITIC B — Prompt/generation quality analysis
// ═══════════════════════════════════════════════════════════════════════════
async function agentCriticB(observations, iteration) {
  const criticConfig = config.critics?.B || {};
  const role = criticConfig.name || 'PROMPT-ENG';
  log(iteration, role, 'Auditing generation quality...');

  const filesToRead = criticConfig.files || Object.keys(ENGINE_FILES).slice(0, 3);
  const sourceBlocks = filesToRead.map(name => {
    const content = readEngineFileTruncated(name, 300);
    if (!content) return '';
    return `\n=== ${name} (${ENGINE_FILES[name]?.role || ''}) ===\n\`\`\`javascript\n${content}\n\`\`\``;
  }).join('\n');

  const systemPrompt = criticConfig.systemPrompt
    || 'You are an expert at engineering LLM prompts for code generation. Return ONLY valid JSON.';

  const userPrompt = criticConfig.buildPrompt
    ? criticConfig.buildPrompt(observations, sourceBlocks)
    : `Analyze the prompts and generation logic in this codebase. Artifacts currently score ${observations.avgScore}/10 on average.

SYSTEMIC ISSUES:
${observations.systemicIssues.slice(0, 10).join('\n')}

SOURCE CODE:
${sourceBlocks}

Find exactly 5 prompt/generation improvements that would raise output quality across ALL artifacts.

Return JSON:
{
  "critiques": [
    {
      "severity": "critical|high|medium",
      "file": "filename",
      "issue": "What's wrong",
      "fix": "Exact change needed",
      "expectedScoreGain": 0.5
    }
  ]
}`;

  const raw = await generateText(systemPrompt, userPrompt, {
    temperature: 0.4, json: true, maxTokens: 4000,
  });

  try { return JSON.parse(raw); }
  catch { log(iteration, role, 'Parse failed'); return { critiques: [] }; }
}

// ═══════════════════════════════════════════════════════════════════════════
// AGENT 4: CRITIC C — Cross-artifact pattern analysis
// ═══════════════════════════════════════════════════════════════════════════
async function agentCriticC(observations, iteration) {
  const criticConfig = config.critics?.C || {};
  const role = criticConfig.name || 'PATTERNS';
  log(iteration, role, 'Analyzing cross-artifact patterns...');

  const systemPrompt = criticConfig.systemPrompt
    || 'You are a quality researcher identifying patterns across generated artifacts. Return ONLY valid JSON.';

  const userPrompt = criticConfig.buildPrompt
    ? criticConfig.buildPrompt(observations)
    : `Analyze this batch of ${TEST_ARTIFACTS.length} artifacts for systemic patterns.

PER-ARTIFACT SCORES:
${JSON.stringify(observations.reports.map(r => ({
  id: r.id,
  overall: r.overall,
  issues: r.issues,
})), null, 2)}

SYSTEMIC ISSUES (appear in 2+ artifacts):
${observations.systemicIssues.join('\n') || 'None'}

Find PATTERNS — things consistently weak or strong across all artifacts. This identifies ENGINE-LEVEL problems vs one-off issues.

Return JSON:
{
  "patterns": {
    "weakest_areas": [
      { "area": "string", "rootCause": "why this is consistently low" }
    ],
    "strongest_areas": [
      { "area": "string" }
    ]
  },
  "topRecommendation": "The single highest-impact engine change to make"
}`;

  const raw = await generateText(systemPrompt, userPrompt, {
    temperature: 0.3, json: true, maxTokens: 2000,
  });

  try { return JSON.parse(raw); }
  catch { log(iteration, role, 'Parse failed'); return { patterns: {}, topRecommendation: '' }; }
}

// ═══════════════════════════════════════════════════════════════════════════
// AGENT 5: STRATEGIST — Pick top 3 engine changes
// ═══════════════════════════════════════════════════════════════════════════
async function agentStrategist(observations, criticA, criticB, criticC, history, iteration) {
  log(iteration, 'STRATEGY', 'Selecting top 3 engine changes...');

  const prevChanges = history.slice(-10).flatMap(h => h.changes.map(c => c.description));

  // Determine which files the critics want to change
  const mentionedFiles = new Set();
  (criticA.critiques || []).forEach(c => { if (c.file) mentionedFiles.add(c.file); });
  (criticB.critiques || []).forEach(c => { if (c.file) mentionedFiles.add(c.file); });
  // Always include top 3 engine files
  Object.keys(ENGINE_FILES).slice(0, 3).forEach(f => mentionedFiles.add(f));

  // Load source with line numbers (max 4 files, 150 lines each)
  const filesToInclude = [...mentionedFiles].slice(0, 4);
  const sourceBlocks = filesToInclude.map(name => {
    const numbered = readEngineFileNumbered(name);
    if (!numbered) return '';
    const lines = numbered.split('\n');
    const content = lines.length > 150
      ? lines.slice(0, 150).join('\n') + `\n// ... (${lines.length - 150} more lines)`
      : numbered;
    return `\n=== ${name} (line-numbered source) ===\n${content}`;
  }).join('\n');

  const domainContext = config.domainContext || `a ${config.name} codebase`;

  const prompt = `You are the chief architect of ${domainContext}. Your committee of experts has analyzed the output. Pick EXACTLY 3 changes to make to the ENGINE SOURCE CODE.

BATCH AVERAGE SCORE: ${observations.avgScore}/10

CRITIC A FINDINGS:
${JSON.stringify(criticA.critiques || [], null, 2)}

CRITIC B FINDINGS:
${JSON.stringify(criticB.critiques || [], null, 2)}

CRITIC C FINDINGS:
${JSON.stringify(criticC, null, 2)}

CHANGES ALREADY MADE (DO NOT REPEAT):
${prevChanges.length > 0 ? prevChanges.map((c, i) => `${i + 1}. ${c}`).join('\n') : 'None — this is iteration 1'}

AVAILABLE ENGINE FILES:
${Object.entries(ENGINE_FILES).map(([name, info]) => `- ${name}: ${info.role}`).join('\n')}

SOURCE CODE (with line numbers):
${sourceBlocks}

Rules:
1. Pick EXACTLY 3 changes — ranked by expected score improvement
2. Each change MUST specify startLine and endLine (inclusive), plus replacement code
3. Lines MUST match actual line numbers shown above
4. Changes must be SAFE — cannot break syntax or module exports
5. DO NOT repeat previous changes
6. Focus on changes that improve ALL artifacts, not just one
7. Prefer small, surgical changes (1-10 lines) over large rewrites

Return JSON:
{
  "rationale": "1-2 sentence strategy for this iteration",
  "changes": [
    {
      "id": "short-slug",
      "description": "What and why (be specific)",
      "file": "filename",
      "expectedGain": 0.3,
      "edit": {
        "startLine": 45,
        "endLine": 47,
        "newCode": "exact replacement code (preserve indentation)"
      }
    }
  ]
}`;

  const raw = await generateText(
    'You are a software architect making surgical engine improvements. Return ONLY valid JSON with exact code edits.',
    prompt,
    { temperature: 0.3, json: true, maxTokens: 6000 }
  );

  try {
    return JSON.parse(raw);
  } catch (parseErr) {
    log(iteration, 'STRATEGY', `Parse failed: ${parseErr.message}`);
    const jsonMatch = raw.match(/```json?\s*([\s\S]*?)```/) || raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try { return JSON.parse(jsonMatch[1] || jsonMatch[0]); } catch {}
    }
    return { rationale: 'parse error', changes: [] };
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// AGENT 6: BUILDER — Apply edits with safety checks
// ═══════════════════════════════════════════════════════════════════════════
function agentBuilder(strategy, iteration) {
  log(iteration, 'BUILD', `Applying ${strategy.changes?.length || 0} engine edits...`);

  const applied = [];
  const failed = [];
  const backups = {};

  for (const change of (strategy.changes || [])) {
    const entry = ENGINE_FILES[change.file];
    if (!entry) {
      failed.push({ id: change.id, reason: `unknown file: ${change.file}` });
      log(iteration, 'BUILD', `  x ${change.id}: unknown file ${change.file}`);
      continue;
    }

    const edit = change.edit;
    if (!edit || (edit.startLine == null && !edit.old)) {
      failed.push({ id: change.id, reason: 'missing edit fields (need startLine+endLine+newCode or old+new)' });
      log(iteration, 'BUILD', `  x ${change.id}: missing edit fields`);
      continue;
    }

    const content = fs.readFileSync(entry.path, 'utf8');

    // Backup before first edit to this file
    if (!backups[change.file]) {
      backups[change.file] = content;
    }

    if (DRY_RUN) {
      log(iteration, 'BUILD', `  ~ ${change.id}: DRY RUN — would edit ${change.file}`);
      applied.push(change.id);
      continue;
    }

    let newContent;

    if (edit.startLine != null && edit.endLine != null && edit.newCode != null) {
      // Line-based edit: replace lines startLine..endLine (1-indexed, inclusive)
      const lines = content.split('\n');
      const start = edit.startLine - 1;
      const end = edit.endLine;

      if (start < 0 || end > lines.length || start >= end) {
        failed.push({ id: change.id, reason: `invalid line range ${edit.startLine}-${edit.endLine} (file has ${lines.length} lines)` });
        log(iteration, 'BUILD', `  x ${change.id}: invalid line range L${edit.startLine}-L${edit.endLine}`);
        continue;
      }

      // Safety: max 30 lines per edit
      if (end - start > 30) {
        failed.push({ id: change.id, reason: `edit too large (${end - start} lines, max 30)` });
        log(iteration, 'BUILD', `  x ${change.id}: edit too large (${end - start} lines)`);
        continue;
      }

      const before = lines.slice(0, start);
      const after = lines.slice(end);
      const newLines = edit.newCode.split('\n');
      newContent = [...before, ...newLines, ...after].join('\n');
      log(iteration, 'BUILD', `  + ${change.id}: replaced L${edit.startLine}-L${edit.endLine} in ${change.file} (${end - start} -> ${newLines.length} lines)`);
      applied.push(change.id);

    } else if (edit.old && edit.new) {
      // Find-and-replace mode (legacy)
      const occurrences = content.split(edit.old).length - 1;
      if (occurrences === 0) {
        failed.push({ id: change.id, reason: 'old string not found in file' });
        log(iteration, 'BUILD', `  x ${change.id}: old string not found in ${change.file}`);
        continue;
      }
      if (occurrences > 1) {
        failed.push({ id: change.id, reason: `old string found ${occurrences} times` });
        log(iteration, 'BUILD', `  x ${change.id}: ambiguous — ${occurrences} matches`);
        continue;
      }
      newContent = content.replace(edit.old, edit.new);
      log(iteration, 'BUILD', `  + ${change.id}: find-replace in ${change.file}`);
      applied.push(change.id);

    } else {
      failed.push({ id: change.id, reason: 'unrecognized edit format' });
      log(iteration, 'BUILD', `  x ${change.id}: unrecognized edit format`);
      continue;
    }

    fs.writeFileSync(entry.path, newContent);
  }

  return { applied, failed, backups };
}

function rollbackEdits(backups) {
  for (const [name, content] of Object.entries(backups)) {
    const entry = ENGINE_FILES[name];
    if (entry) {
      fs.writeFileSync(entry.path, content);
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// VERIFY — Rebuild and check nothing broke
// ═══════════════════════════════════════════════════════════════════════════
function verifyBuild(iteration) {
  log(iteration, 'VERIFY', 'Rebuilding all artifacts...');

  // Check modules still load
  if (config.verifyModules !== false) {
    try {
      for (const entry of Object.values(ENGINE_FILES)) {
        delete require.cache[require.resolve(entry.path)];
      }
      // Try to require each file
      for (const entry of Object.values(ENGINE_FILES)) {
        require(entry.path);
      }
      log(iteration, 'VERIFY', '  + All modules compile');
    } catch (err) {
      log(iteration, 'VERIFY', `  x Module compile error: ${err.message.substring(0, 200)}`);
      return { success: false, reason: `compile error: ${err.message.substring(0, 200)}` };
    }
  }

  // Rebuild
  const results = buildArtifacts();
  const successes = results.filter(r => r.success).length;
  const failures = results.filter(r => !r.success);

  log(iteration, 'VERIFY', `  Build: ${successes}/${results.length} succeeded`);
  failures.forEach(f => log(iteration, 'VERIFY', `  x ${f.id}: ${f.reason?.substring(0, 100)}`));

  if (failures.length > 0) {
    return { success: false, reason: `${failures.length} artifacts failed to build`, results };
  }

  return { success: true, results };
}

// ═══════════════════════════════════════════════════════════════════════════
// MAIN OODA LOOP
// ═══════════════════════════════════════════════════════════════════════════
async function runOODA() {
  console.log(`
+--------------------------------------------------------------+
|  OODA ENGINE — ${(config.name || 'Autonomous Improvement').padEnd(43)}|
|                                                              |
|  ${String(TEST_ARTIFACTS.length).padEnd(3)} artifacts x ${String(MAX_ITERATIONS).padEnd(4)} max iterations                  |
|  6 agents: Observer, CriticA, CriticB, CriticC, Strategy, Build |
|  ${DRY_RUN ? 'DRY RUN MODE — no files will be modified              ' : 'Target: raise batch average score every iteration        '}|
+--------------------------------------------------------------+
`);

  const state = loadState();
  const startTime = Date.now();

  const maxIter = state.iteration + MAX_ITERATIONS;
  for (let i = state.iteration + 1; i <= maxIter; i++) {
    const iterStart = Date.now();
    console.log(`\n${'─'.repeat(70)}`);
    log(i, 'LOOP', `ITERATION ${i}/${MAX_ITERATIONS} | Best avg: ${state.bestAvgScore}/10 | Plateau: ${state.plateau}/${PLATEAU_LIMIT}`);
    console.log(`${'─'.repeat(70)}`);

    try {
      // ── STEP 1: Build ──
      log(i, 'BUILD', 'Building all artifacts with current engine...');
      const buildResults = buildArtifacts();
      const buildSuccesses = buildResults.filter(r => r.success).length;
      log(i, 'BUILD', `${buildSuccesses}/${buildResults.length} artifacts built`);

      if (buildSuccesses === 0) {
        log(i, 'LOOP', 'No artifacts built — cannot proceed');
        state.iteration = i;
        saveState(state);
        continue;
      }

      // ── STEP 2: OBSERVE ──
      const observations = await agentObserve(buildResults, i);
      await sleep(RATE_LIMIT_MS);

      // ── STEP 3: ORIENT — Three critic agents ──
      const criticAResult = await agentCriticA(observations, i);
      await sleep(RATE_LIMIT_MS);

      const criticBResult = await agentCriticB(observations, i);
      await sleep(RATE_LIMIT_MS);

      const criticCResult = await agentCriticC(observations, i);
      await sleep(RATE_LIMIT_MS);

      // ── STEP 4: DECIDE ──
      const strategy = await agentStrategist(observations, criticAResult, criticBResult, criticCResult, state.history, i);
      await sleep(RATE_LIMIT_MS);

      if (!strategy.changes || strategy.changes.length === 0) {
        log(i, 'LOOP', 'Strategist proposed no changes — incrementing plateau');
        state.plateau++;
        state.iteration = i;
        saveState(state);
        if (state.plateau >= PLATEAU_LIMIT) break;
        continue;
      }

      log(i, 'STRATEGY', `Plan: ${strategy.rationale}`);
      strategy.changes.forEach(c => log(i, 'STRATEGY', `  -> [${c.file}] ${c.description}`));

      // ── STEP 5: ACT ──
      const buildResult = agentBuilder(strategy, i);

      if (buildResult.applied.length === 0) {
        log(i, 'LOOP', 'No changes applied — all edits failed');
        state.plateau++;
        state.iteration = i;
        saveState(state);
        if (state.plateau >= PLATEAU_LIMIT) break;
        continue;
      }

      // ── STEP 6: VERIFY ──
      if (!DRY_RUN) {
        const verification = verifyBuild(i);

        if (!verification.success) {
          log(i, 'LOOP', `ROLLING BACK — ${verification.reason}`);
          rollbackEdits(buildResult.backups);
          state.plateau++;
          state.iteration = i;
          saveState(state);
          if (state.plateau >= PLATEAU_LIMIT) break;
          continue;
        }

        // Re-score
        log(i, 'VERIFY', 'Re-scoring rebuilt artifacts...');
        const newObservations = await agentObserve(verification.results, i);

        const delta = parseFloat((newObservations.avgScore - observations.avgScore).toFixed(2));
        const improved = newObservations.avgScore > state.bestAvgScore;

        state.history.push({
          iteration: i,
          prevAvgScore: observations.avgScore,
          newAvgScore: newObservations.avgScore,
          delta,
          changes: strategy.changes.map(c => ({ id: c.id, description: c.description, file: c.file })),
          applied: buildResult.applied,
          failed: buildResult.failed,
          rationale: strategy.rationale,
          durationSec: Math.round((Date.now() - iterStart) / 1000),
          artifactScores: newObservations.reports.map(r => ({ id: r.id, score: r.overall })),
        });

        if (improved) {
          state.bestAvgScore = newObservations.avgScore;
          state.plateau = 0;
          log(i, 'LOOP', `>>> IMPROVED: ${newObservations.avgScore}/10 (was ${observations.avgScore}, d${delta >= 0 ? '+' : ''}${delta})`);
        } else if (delta >= REGRESSION_THRESHOLD) {
          state.plateau++;
          log(i, 'LOOP', `=== FLAT: ${newObservations.avgScore}/10 (d${delta >= 0 ? '+' : ''}${delta}, plateau ${state.plateau}/${PLATEAU_LIMIT})`);
        } else {
          log(i, 'LOOP', `<<< REGRESSION: ${newObservations.avgScore}/10 (d${delta}) — ROLLING BACK`);
          rollbackEdits(buildResult.backups);
          state.plateau++;
        }
      } else {
        state.history.push({
          iteration: i,
          dryRun: true,
          changes: strategy.changes.map(c => ({ id: c.id, description: c.description, file: c.file })),
          applied: buildResult.applied,
          failed: buildResult.failed,
          rationale: strategy.rationale,
        });
      }

      state.iteration = i;
      saveState(state);

      if (state.plateau >= PLATEAU_LIMIT) {
        log(i, 'LOOP', `PLATEAU — no improvement for ${PLATEAU_LIMIT} iterations. Stopping.`);
        break;
      }

      const elapsed = Math.round((Date.now() - iterStart) / 1000);
      const totalElapsed = Math.round((Date.now() - startTime) / 60000);
      log(i, 'LOOP', `Iteration ${i} complete in ${elapsed}s (total: ${totalElapsed}min)`);

    } catch (err) {
      log(i, 'ERROR', err.message);
      if (err.message.includes('429') || err.message.includes('rate') || err.message.includes('quota')) {
        log(i, 'ERROR', 'Rate limited — backing off 60s...');
        await sleep(60_000);
      } else {
        state.iteration = i;
        saveState(state);
        await sleep(5000);
      }
    }
  }

  printReport(state);
  return state;
}

// ═══════════════════════════════════════════════════════════════════════════
// REPORT
// ═══════════════════════════════════════════════════════════════════════════
function printReport(state) {
  const totalTime = state.history.reduce((acc, h) => acc + (h.durationSec || 0), 0);

  console.log(`\n${'='.repeat(70)}`);
  console.log(`  OODA ENGINE COMPLETE — ${config.name || 'Run'}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`  Iterations completed: ${state.iteration}`);
  console.log(`  Best batch average:   ${state.bestAvgScore}/10`);
  console.log(`  Total runtime:        ${Math.round(totalTime / 60)}min`);

  const scores = state.history.filter(h => h.newAvgScore).map(h => h.newAvgScore);
  if (scores.length > 0) {
    console.log(`\n  Score progression: ${scores.map(s => s.toFixed(1)).join(' -> ')}`);
  }

  console.log(`\n  Engine changes applied:`);
  state.history.forEach(h => {
    if (h.dryRun) {
      console.log(`    i${String(h.iteration).padStart(3, '0')} [DRY RUN] ${h.rationale || ''}`);
    } else {
      const marker = (h.delta || 0) > 0 ? '>>>' : (h.delta || 0) >= REGRESSION_THRESHOLD ? '===' : '<<<';
      console.log(`    i${String(h.iteration).padStart(3, '0')} ${marker} ${(h.newAvgScore || 0).toFixed(1)} (d${(h.delta || 0) >= 0 ? '+' : ''}${(h.delta || 0).toFixed(1)}) — ${h.rationale || ''}`);
    }
    (h.changes || []).forEach(c => console.log(`          -> [${c.file}] ${c.description}`));
  });

  // Save markdown report
  const reportFile = path.join(STATE_DIR, 'report.md');
  const md = [
    `# OODA Engine Report — ${config.name || 'Run'}`,
    ``,
    `**Date:** ${new Date().toISOString().split('T')[0]}`,
    `**Iterations:** ${state.iteration} | **Best Score:** ${state.bestAvgScore}/10 | **Runtime:** ${Math.round(totalTime / 60)}min`,
    ``,
    `## Score Progression`,
    ``,
    `| Iter | Avg Score | Delta | Strategy |`,
    `|------|-----------|-------|----------|`,
    ...state.history.map(h => {
      const d = (h.delta || 0) >= 0 ? `+${(h.delta || 0).toFixed(1)}` : (h.delta || 0).toFixed(1);
      return `| ${h.iteration} | ${(h.newAvgScore || 0).toFixed(1)} | ${d} | ${h.rationale || 'n/a'} |`;
    }),
    ``,
    `## Changes`,
    ``,
    ...state.history.flatMap(h => [
      `### Iteration ${h.iteration}`,
      `**Strategy:** ${h.rationale || 'n/a'}`,
      ...(h.changes || []).map(c => `- **[${c.file}]** ${c.description}`),
      `**Applied:** ${(h.applied || []).join(', ')} | **Failed:** ${(h.failed || []).map(f => f.id || f).join(', ') || 'none'}`,
      ``,
    ]),
  ].join('\n');

  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(reportFile, md);
  console.log(`\n  Report saved: ${reportFile}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// CLI
// ═══════════════════════════════════════════════════════════════════════════
async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--help')) {
    console.log(`
OODA ENGINE — Autonomous Code Improvement

Point it at any codebase that produces scorable output. It builds, scores,
critiques, and makes surgical source code edits — then verifies the changes
actually improved things.

Usage:
  node ooda.js                     Run with ooda.config.js
  node ooda.js --config=my.js      Custom config file
  node ooda.js --max=20            Limit to 20 iterations
  node ooda.js --dry-run           Analyze but don't modify files
  node ooda.js --status            Show current progress
  node ooda.js --reset             Reset state (archive old)

6 Agents:
  1. OBSERVER   — Scores every artifact using your scoring function
  2. CRITIC A   — Domain-specific code analysis
  3. CRITIC B   — Prompt/generation quality analysis
  4. CRITIC C   — Cross-artifact pattern analysis
  5. STRATEGIST — Picks top 3 engine changes per iteration
  6. BUILDER    — Applies source code edits with safety checks

Config: Create ooda.config.js — see examples/ for templates.
`);
    return;
  }

  const maxFlag = args.find(a => a.startsWith('--max='));
  if (maxFlag) process.env.OODA_MAX_ITERATIONS = maxFlag.split('=')[1];

  if (args.includes('--status')) {
    const state = loadState();
    printReport(state);
    return;
  }

  if (args.includes('--reset')) {
    const stateFile = path.join(STATE_DIR, 'state.json');
    if (fs.existsSync(stateFile)) {
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      fs.renameSync(stateFile, path.join(STATE_DIR, `state-${ts}.json`));
      console.log('State archived and reset.');
    }
    return;
  }

  await runOODA();
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
