// instance-manager.js — Manage autoresearch instances
//
// Each instance is a real autoresearch setup: a coding agent (Claude, Codex, etc.)
// running program.md against a git branch. The manager handles:
//   - Setting up workspaces (clone repo, prepare data, create branches)
//   - Generating program.md files (the executive's main control surface)
//   - Spawning coding agents pointed at program.md
//   - Monitoring results.tsv for progress
//   - Detecting plateaus and reporting to the executive
//   - Cross-pollinating insights between instances

const path = require('path');
const fs = require('fs');
const { spawn, execSync } = require('child_process');
const EventEmitter = require('events');
const {
  setupWorkspace,
  setupGeneralizedWorkspace,
  generateProgramMd,
  parseResults,
  getBestResult,
  detectPlateau,
} = require('./autoresearch');

class InstanceManager extends EventEmitter {
  constructor(hub, options = {}) {
    super();
    this.hub = hub;
    this.instances = new Map(); // id → instance state
    this.maxConcurrent = options.maxConcurrent || 4;
    this.workDir = options.workDir || process.cwd();
    this.agentCommand = options.agentCommand || null; // e.g. 'claude-code' or 'codex'
    this._pollInterval = null;
  }

  // ── Spawn an autoresearch instance ─────────────────────────────────────

  async spawn(track, context = {}) {
    if (this.instances.size >= this.maxConcurrent) {
      console.log(`  [INSTANCES] At capacity (${this.maxConcurrent}). Queue ${track.id}.`);
      return null;
    }

    if (this.instances.has(track.id)) {
      console.log(`  [INSTANCES] ${track.id} already running.`);
      return null;
    }

    // Set up the autoresearch workspace
    let workspace;
    if (track.ml !== false && !track.targetFile) {
      // Standard ML autoresearch (optimize train.py against val_bpb)
      workspace = setupWorkspace({
        workDir: path.join(this.workDir, '.executive', track.id),
        branch: track.baseBranch,
        tag: track.id,
        skipPrepare: track.skipPrepare,
      });
    } else {
      // Generalized autoresearch (any file, any metric)
      workspace = setupGeneralizedWorkspace({
        workDir: track.workDir || this.workDir,
        targetFile: track.targetFile,
        evalCommand: track.evalCommand || track.experimentCommand,
        metric: track.metric || 'score',
        metricDirection: track.metricDirection || 'higher',
        tag: track.id,
      });
    }

    // Generate the program.md (the executive's control surface)
    const programContent = await generateProgramMd(track, workspace, context);
    fs.writeFileSync(workspace.programMd, programContent);

    // Register in hub
    this.hub.registerInstance(track.id, {
      id: track.id,
      name: track.name,
      description: track.description,
      metric: workspace.metric || 'val_bpb',
      metricDirection: workspace.metricDirection || 'lower',
      relatedGoals: track.relatedGoals || [],
      priority: track.priority || 'medium',
      workspacePath: workspace.repoDir,
      resultsTsvPath: workspace.resultsTsv,
      programMdPath: workspace.programMd,
      targetFile: workspace.targetFile,
    });

    // Spawn the coding agent
    const proc = this._spawnAgent(track, workspace);

    const instance = {
      process: proc,
      track,
      workspace,
      startedAt: Date.now(),
      lastResultCount: 0,
      bestMetric: null,
    };

    this.instances.set(track.id, instance);
    this.hub.updateInstanceStatus(track.id, 'running');

    console.log(`  [INSTANCES] Spawned: ${track.id}`);
    console.log(`    Workspace: ${workspace.repoDir}`);
    console.log(`    Program:   ${workspace.programMd}`);
    console.log(`    Results:   ${workspace.resultsTsv}`);

    // Start polling results.tsv for this instance
    this._startPolling();

    return track.id;
  }

  // ── Spawn the actual coding agent ──────────────────────────────────────

  _spawnAgent(track, workspace) {
    const agentCmd = track.agentCommand || this.agentCommand;

    if (!agentCmd) {
      // No agent command configured — write a helper script the user can
      // point their coding agent at manually
      const helperPath = path.join(workspace.stateDir || workspace.repoDir, 'start-agent.sh');
      fs.writeFileSync(helperPath, `#!/bin/bash
# Point your coding agent at program.md in this workspace:
#
#   claude-code "read ${workspace.programMd} and follow the instructions"
#   # or
#   codex "read ${workspace.programMd} and follow the instructions"
#
# The executive will monitor results.tsv for progress.
echo "Workspace: ${workspace.repoDir}"
echo "Program:   ${workspace.programMd}"
echo "Results:   ${workspace.resultsTsv}"
echo ""
echo "Start your coding agent and point it at program.md"
`, { mode: 0o755 });

      console.log(`  [INSTANCES] No agent command configured. Run manually:`);
      console.log(`    ${helperPath}`);
      return null;
    }

    // Spawn the coding agent as a child process
    // The agent reads program.md and runs the experiment loop
    let proc;
    const prompt = `Read the file ${workspace.programMd} and follow the instructions exactly. This is an autoresearch experiment loop — run it until interrupted.`;

    if (agentCmd.includes('claude')) {
      proc = spawn(agentCmd, ['--print', '-p', prompt], {
        cwd: workspace.repoDir,
        env: { ...process.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } else if (agentCmd.includes('codex')) {
      proc = spawn(agentCmd, [prompt], {
        cwd: workspace.repoDir,
        env: { ...process.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } else {
      // Generic: pass prompt as first arg
      proc = spawn(agentCmd, [prompt], {
        cwd: workspace.repoDir,
        env: { ...process.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: true,
      });
    }

    proc.on('exit', (code) => {
      const instance = this.instances.get(track.id);
      const results = parseResults(workspace.resultsTsv);
      this.instances.delete(track.id);
      this.hub.updateInstanceStatus(track.id, code === 0 ? 'completed' : 'failed', {
        exitCode: code,
        experiments: results.length,
        bestMetric: instance?.bestMetric,
        runtime: instance ? Math.round((Date.now() - instance.startedAt) / 1000) : 0,
      });
      this.emit('exit', { instanceId: track.id, code, experiments: results.length });
      console.log(`  [INSTANCES] ${track.id} exited (code ${code}, ${results.length} experiments)`);
    });

    if (proc.stdout) {
      proc.stdout.on('data', (data) => {
        // Log agent output to hub
        const text = data.toString().trim();
        if (text) {
          this.hub.logResult(track.id, { agentOutput: text.substring(0, 500) });
        }
      });
    }

    return proc;
  }

  // ── Monitor results.tsv ────────────────────────────────────────────────
  // The executive's "eyes" — polls each instance's results.tsv to detect
  // new experiments, improvements, and plateaus.

  _startPolling() {
    if (this._pollInterval) return;
    this._pollInterval = setInterval(() => this._pollResults(), 15000); // every 15s
  }

  _stopPolling() {
    if (this._pollInterval) {
      clearInterval(this._pollInterval);
      this._pollInterval = null;
    }
  }

  _pollResults() {
    for (const [id, instance] of this.instances) {
      const results = parseResults(instance.workspace.resultsTsv);
      const newCount = results.length;

      if (newCount > instance.lastResultCount) {
        const newResults = results.slice(instance.lastResultCount);
        instance.lastResultCount = newCount;

        for (const result of newResults) {
          // Log to hub
          this.hub.logResult(id, result);
          this.hub.post('results', {
            instanceId: id,
            experiment: newCount,
            ...result,
          });

          // Track best metric
          const metricKey = instance.workspace.metric || 'val_bpb';
          const metricVal = result[metricKey];
          if (metricVal != null && !isNaN(metricVal)) {
            const direction = instance.workspace.metricDirection || 'lower';
            if (instance.bestMetric === null ||
                (direction === 'lower' ? metricVal < instance.bestMetric : metricVal > instance.bestMetric)) {
              instance.bestMetric = metricVal;
              this.emit('improvement', { instanceId: id, metric: metricVal, result });
            }
          }

          this.emit('result', { instanceId: id, result });
        }
      }

      // Check for plateau
      const plateau = detectPlateau(instance.workspace.resultsTsv);
      if (plateau.plateaued) {
        this.emit('plateau', { instanceId: id, ...plateau });
      }
    }
  }

  // ── Steer an instance (rewrite its program.md) ─────────────────────────

  async steer(instanceId, newDirective, context = {}) {
    const instance = this.instances.get(instanceId);
    if (!instance) return false;

    console.log(`  [INSTANCES] Steering ${instanceId}: ${newDirective.substring(0, 100)}`);

    // Update the program.md with new focus
    const track = {
      ...instance.track,
      approach: newDirective,
    };
    const programContent = await generateProgramMd(track, instance.workspace, context);
    fs.writeFileSync(instance.workspace.programMd, programContent);

    // Post to hub discussion so the agent can pick up the change
    this.hub.post('discussion', {
      author: 'executive',
      to: instanceId,
      text: `REDIRECT: ${newDirective}`,
    });

    this.hub.sendDirective(instanceId, {
      action: 'redirect',
      approach: newDirective,
    });

    return true;
  }

  // ── Kill an instance ───────────────────────────────────────────────────

  kill(instanceId, reason = 'executive decision') {
    const instance = this.instances.get(instanceId);
    if (!instance) return false;

    console.log(`  [INSTANCES] Killing ${instanceId}: ${reason}`);

    this.hub.post('executive', {
      action: 'kill',
      instanceId,
      reason,
    });

    if (instance.process) {
      instance.process.kill('SIGTERM');
      setTimeout(() => {
        if (this.instances.has(instanceId)) {
          instance.process?.kill('SIGKILL');
          this.instances.delete(instanceId);
        }
      }, 5000);
    } else {
      this.instances.delete(instanceId);
    }

    this.hub.updateInstanceStatus(instanceId, 'killed', { reason });
    return true;
  }

  killAll(reason = 'executive shutdown') {
    for (const [id] of this.instances) {
      this.kill(id, reason);
    }
    this._stopPolling();
  }

  // ── Status snapshot ────────────────────────────────────────────────────

  status() {
    const instances = [];
    for (const [id, inst] of this.instances) {
      const results = parseResults(inst.workspace.resultsTsv);
      const plateau = detectPlateau(inst.workspace.resultsTsv);

      instances.push({
        id,
        name: inst.track.name,
        experiments: results.length,
        bestMetric: inst.bestMetric,
        plateau: plateau.plateaued,
        keepRate: plateau.keepRate,
        runtimeMinutes: Math.round((Date.now() - inst.startedAt) / 60000),
        priority: inst.track.priority,
      });
    }

    return {
      running: this.instances.size,
      capacity: this.maxConcurrent,
      instances,
    };
  }

  // ── Cross-pollinate insights between instances ─────────────────────────

  getCrossInstanceInsights() {
    const insights = [];

    for (const [id, inst] of this.instances) {
      const best = getBestResult(
        inst.workspace.resultsTsv,
        inst.workspace.metric || 'val_bpb',
        inst.workspace.metricDirection || 'lower'
      );

      if (best && best.description) {
        insights.push({
          source: id,
          insight: `Best approach so far: ${best.description} (${inst.workspace.metric || 'val_bpb'}: ${best[inst.workspace.metric || 'val_bpb']})`,
        });
      }
    }

    return insights;
  }
}

module.exports = { InstanceManager };
