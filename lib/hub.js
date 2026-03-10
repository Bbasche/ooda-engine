// hub.js — Central coordination hub for research instances
//
// Inspired by autoresearch's agenthub: a shared space where instances post
// results, read each other's findings, and receive directives from the executive.
//
// All state is file-based (no HTTP server needed). Instances write to the hub
// directory, the executive reads from it. Simple, debuggable, works offline.

const fs = require('fs');
const path = require('path');

class Hub {
  constructor(hubDir) {
    this.hubDir = hubDir;
    this.channelsDir = path.join(hubDir, 'channels');
    this.instancesDir = path.join(hubDir, 'instances');
    fs.mkdirSync(this.channelsDir, { recursive: true });
    fs.mkdirSync(this.instancesDir, { recursive: true });
  }

  // ── Instance registry ──────────────────────────────────────────────────

  registerInstance(id, meta) {
    const dir = path.join(this.instancesDir, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({
      ...meta,
      registeredAt: new Date().toISOString(),
      status: 'registered',
    }, null, 2));
  }

  updateInstanceStatus(id, status, extra = {}) {
    const metaPath = path.join(this.instancesDir, id, 'meta.json');
    if (!fs.existsSync(metaPath)) return;
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    meta.status = status;
    meta.updatedAt = new Date().toISOString();
    Object.assign(meta, extra);
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  }

  getInstanceMeta(id) {
    const metaPath = path.join(this.instancesDir, id, 'meta.json');
    if (!fs.existsSync(metaPath)) return null;
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  }

  listInstances() {
    if (!fs.existsSync(this.instancesDir)) return [];
    return fs.readdirSync(this.instancesDir)
      .filter(d => fs.statSync(path.join(this.instancesDir, d)).isDirectory())
      .map(id => this.getInstanceMeta(id))
      .filter(Boolean);
  }

  // ── Results log (append-only per instance) ─────────────────────────────

  logResult(instanceId, result) {
    const dir = path.join(this.instancesDir, instanceId);
    fs.mkdirSync(dir, { recursive: true });
    const entry = {
      ...result,
      timestamp: new Date().toISOString(),
    };
    fs.appendFileSync(
      path.join(dir, 'results.jsonl'),
      JSON.stringify(entry) + '\n'
    );
  }

  getResults(instanceId, limit = 50) {
    const file = path.join(this.instancesDir, instanceId, 'results.jsonl');
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).map(l => {
      try { return JSON.parse(l); }
      catch { return null; }
    }).filter(Boolean);
  }

  getAllResults(limit = 100) {
    const instances = this.listInstances();
    const all = [];
    for (const inst of instances) {
      const results = this.getResults(inst.id, limit);
      for (const r of results) {
        all.push({ instanceId: inst.id, ...r });
      }
    }
    return all.sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  }

  // ── Channels (shared discussion) ───────────────────────────────────────
  // Like autoresearch's #results and #discussion channels

  post(channel, message) {
    const file = path.join(this.channelsDir, `${channel}.jsonl`);
    const entry = {
      ...message,
      timestamp: new Date().toISOString(),
    };
    fs.appendFileSync(file, JSON.stringify(entry) + '\n');
  }

  read(channel, limit = 50) {
    const file = path.join(this.channelsDir, `${channel}.jsonl`);
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).map(l => {
      try { return JSON.parse(l); }
      catch { return null; }
    }).filter(Boolean);
  }

  // ── Directives (executive → instance) ──────────────────────────────────

  sendDirective(instanceId, directive) {
    const dir = path.join(this.instancesDir, instanceId);
    fs.mkdirSync(dir, { recursive: true });
    const entry = {
      ...directive,
      timestamp: new Date().toISOString(),
      acknowledged: false,
    };
    fs.appendFileSync(
      path.join(dir, 'directives.jsonl'),
      JSON.stringify(entry) + '\n'
    );
  }

  getDirectives(instanceId) {
    const file = path.join(this.instancesDir, instanceId, 'directives.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').trim().split('\n')
      .filter(Boolean)
      .map(l => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
  }

  // ── Snapshot (full hub state for the executive LLM) ────────────────────

  snapshot() {
    const instances = this.listInstances();
    const snapshot = {
      timestamp: new Date().toISOString(),
      instances: instances.map(inst => ({
        ...inst,
        recentResults: this.getResults(inst.id, 10),
        pendingDirectives: this.getDirectives(inst.id).filter(d => !d.acknowledged),
      })),
      channels: {
        results: this.read('results', 20),
        discussion: this.read('discussion', 20),
        executive: this.read('executive', 10),
      },
    };
    return snapshot;
  }
}

module.exports = { Hub };
