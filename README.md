# ooda-engine v2 — Executive Harness for Autoresearch

Higher-order orchestration layer built on [Karpathy's autoresearch](https://github.com/karpathy/autoresearch). Translates business goals into parallel autoresearch instances, monitors their progress, cross-pollinates insights, and makes portfolio-level decisions.

Where autoresearch optimizes **one file** against **one metric** with **one agent**, the executive orchestrates **many instances** against **many goals** with **strategic oversight**.

```
┌─────────────────────────────────────────────────────┐
│              OODA EXECUTIVE (this repo)              │
│  Goals → Decompose → Spawn → Monitor → Decide → Act │
├─────────────┬───────────────┬───────────────────────┤
│ Instance A  │ Instance B    │ Instance C            │
│ autoresearch│ autoresearch  │ autoresearch           │
│ train.py    │ train.py      │ config.ts              │
│ ↕ val_bpb   │ ↕ peak_vram   │ ↕ p95_latency          │
│ branch: A   │ branch: B     │ branch: C              │
└─────────────┴───────────────┴───────────────────────┘
```

## How it works

### The autoresearch protocol

Each instance follows Karpathy's autoresearch protocol:
1. Read `program.md` (research instructions)
2. Edit the target file (`train.py` or any file)
3. `git commit`
4. Run experiment, measure metric
5. If improved → keep. If not → `git reset --hard HEAD~1`
6. Repeat forever

### What the executive adds

The executive is the **control plane** that autoresearch doesn't have:

1. **Mission decomposition** — LLM translates business goals into parallel research tracks, each becoming an autoresearch instance
2. **Program.md generation** — The executive writes each instance's `program.md`, injecting cross-instance insights, learned patterns, and strategic focus
3. **Portfolio monitoring** — Polls `results.tsv` from every instance, tracks progress toward business KPIs
4. **Strategic rebalancing** — Kills underperformers, redirects stalled tracks, spawns new approaches. Uses the OODA cycle (Observe → Orient → Decide → Act) at the portfolio level
5. **Cross-pollination** — Insights from one instance get injected into other instances' `program.md` files
6. **Escalation** — When all instances plateau, re-decomposes goals from scratch with entirely fresh approaches
7. **Skill memory** — Patterns learned across all instances persist in SQLite, improving future runs

### The OODA executive cycle

```
OBSERVE  → Read results.tsv from all instances, compute goal progress
ORIENT   → LLM analyzes portfolio: who's performing, who's stalled, what opportunities
DECIDE   → LLM recommends actions: spawn, kill, redirect, combine, escalate, hold
ACT      → Execute decisions via instance manager
```

The executive runs on a slower cadence (every 15min by default) while individual instances experiment every ~5 minutes.

## Quick start

```bash
npm install ooda-engine
```

1. Create `executive.config.js`:

```javascript
module.exports = {
  name: 'My Optimization Portfolio',

  goals: [
    {
      id: 'model-quality',
      description: 'Improve model quality',
      metric: 'val_bpb',
      current: 0.998,
      target: 0.950,
      weight: 0.5,
      direction: 'lower',
    },
    {
      id: 'memory',
      description: 'Reduce GPU memory',
      metric: 'peak_vram_gb',
      current: 12.0,
      target: 8.0,
      weight: 0.3,
      direction: 'lower',
    },
  ],

  // Optional: pre-define tracks. Omit to let the LLM decompose goals.
  tracks: [
    {
      id: 'arch-search',
      name: 'Architecture Search',
      description: 'Find optimal depth/width tradeoff',
      approach: 'Vary num_layers and d_model systematically',
      metric: 'val_bpb',
      metricDirection: 'lower',
      relatedGoals: ['model-quality'],
      priority: 'critical',
    },
  ],

  agentCommand: 'claude-code',  // or 'codex', or null for manual
  maxConcurrentInstances: 4,
};
```

2. Run:

```bash
# Plan without spawning (see what tracks get generated)
node executive.js --dry-run

# Full run — spawns autoresearch instances and manages them
node executive.js

# Specify coding agent
node executive.js --agent=claude-code

# Custom review interval
node executive.js --interval=10

# Check portfolio status
node executive.js --status
```

## Architecture

```
executive.js               CLI entry point for v2 executive harness
ooda.js                    v1 OODA loop (still works standalone)
lib/
  autoresearch.js          Adapter for Karpathy's autoresearch
                           - Workspace setup (clone, branch, prepare)
                           - program.md generation (the control surface)
                           - results.tsv parsing
                           - Plateau detection
                           - Hub API client (for agenthub mode)
  executive-loop.js        Meta-OODA loop over autoresearch instances
  instance-manager.js      Spawn/monitor/steer/kill instances
  hub.js                   Central coordination (file-based + hub API)
  mission.js               Goal decomposition via LLM
  ai.js                    Unified AI client (Gemini / OpenAI)
  db.js                    SQLite skill storage
  skill-memory.js          Cross-instance learning persistence
  reviewer.js              Multi-agent QA panel (usable standalone)
examples/
  executive.config.js                Example: ML optimization portfolio
  executive.generalized.config.js    Example: Full-stack product optimization
  ooda.config.js                     Example: v1 single-loop config
```

## Control surfaces

The executive steers autoresearch through these mechanisms:

| Surface | How | When |
|---------|-----|------|
| **program.md** | Generate/rewrite research instructions | On spawn, on redirect |
| **Git branches** | Each instance gets its own `autoresearch/<tag>` branch | On spawn |
| **#discussion channel** | Post strategic direction for agents to read | On redirect, on cross-pollination |
| **Kill signal** | SIGTERM the agent process | When an instance underperforms |
| **Hub API** | Push/pull commits, coordinate multi-machine runs | In agenthub mode |

## Use cases unlocked by the executive layer

### 1. Multi-objective ML research
Run autoresearch on the same model targeting different objectives simultaneously. One instance minimizes val_bpb, another minimizes VRAM, another maximizes throughput. The executive manages the tradeoffs and finds the Pareto frontier.

### 2. Full-stack product optimization
Not just ML — the autoresearch protocol works for any "modify file → run → measure" loop. One instance optimizes API latency (modify server config, run load test), another optimizes Lighthouse score (modify layout, run lighthouse), another optimizes conversion (modify copy, run A/B proxy). The executive coordinates all three toward a unified product quality score.

### 3. Adversarial research
Red-team / blue-team autoresearch. One instance tries to find adversarial inputs that break the model. Another instance hardens the model against those inputs. The executive feeds red-team findings into the blue-team's program.md and vice versa. Converges toward a robust system.

### 4. Scientific hypothesis portfolio
Exploring a research question from multiple angles. Each instance pursues a different hypothesis (different algorithms, different problem framings, different data subsets). The executive tracks which hypotheses show promise, kills dead ends, and doubles down on the most productive threads. Like managing a research lab budget.

### 5. Continuous production optimization
Run the executive perpetually against production metrics. Instances experiment in staging, the executive promotes proven improvements to production. When the landscape shifts (new traffic patterns, new data), the executive detects metric regression and spins up fresh tracks automatically.

### 6. Multi-codebase coordination
One instance optimizes the model, another the serving infrastructure, another the client SDK. The executive ensures compatibility: if the model instance changes output format, the serving instance's program.md gets updated with the new contract. Prevents the classic "works in isolation, breaks in integration" problem.

### 7. Market-responsive R&D
The executive monitors external signals (analytics APIs, competitor tracking, user feedback) alongside instance metrics. If the market shifts, the executive re-decomposes goals: kill the tracks that no longer matter, spawn new ones aligned with the new reality.

### 8. Cost-optimized research
Different instances on different hardware tiers. The executive runs speculative/exploratory tracks on cheap GPUs and promotes promising directions to expensive hardware for verification. Portfolio management applied to compute spend.

### 9. Multi-agent knowledge synthesis
Each instance explores a different sub-domain of a problem. The executive reads their git histories and results, synthesizes cross-domain insights via LLM, and creates "combined" instances that merge the best ideas from multiple tracks. Emergent research directions that no single agent would discover.

### 10. Automated ablation studies
The executive systematically decomposes a complex system into components, spawns one autoresearch instance per component to find its optimal configuration, then creates a final "integration" instance that combines all the per-component optima. Structured ablation at scale.

## v1 mode (single OODA loop)

The original OODA engine still works exactly as before:

```bash
node ooda.js                     # Run with ooda.config.js
node ooda.js --config=my.js      # Custom config
node ooda.js --dry-run            # Analyze without modifying
node ooda.js --status             # View progress
```

See `examples/ooda.config.js` for the v1 configuration format.

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `AI_PROVIDER` | `gemini` | `gemini` or `openai` |
| `GEMINI_API_KEY` | — | Required if using Gemini |
| `OPENAI_API_KEY` | — | Required if using OpenAI |
| `OODA_MAX_ITERATIONS` | `100` | Max iterations (v1 mode) |
| `OODA_DB_PATH` | `./skills.db` | SQLite database for skill memory |
| `AGENT_COMMAND` | — | Coding agent CLI (e.g. `claude-code`) |
| `AUTORESEARCH_HUB_URL` | — | Hub URL for agenthub mode |
| `AUTORESEARCH_API_KEY` | — | Hub API key |

## License

MIT
