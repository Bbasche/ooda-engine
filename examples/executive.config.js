// executive.config.js — Example executive harness configuration
//
// This example shows how to orchestrate multiple autoresearch instances
// toward business goals. The executive decomposes goals into research
// tracks, spawns autoresearch agents, and manages the portfolio.

module.exports = {
  // ── Identity ──────────────────────────────────────────────────────────
  name: 'LLM Training Optimization',
  domainContext: 'Optimizing a small GPT model across multiple dimensions simultaneously',

  // ── Business goals ────────────────────────────────────────────────────
  // The executive translates these into research tracks.
  // Each goal has a metric, current value, target, and weight.
  goals: [
    {
      id: 'model-quality',
      description: 'Improve model quality (val_bpb)',
      metric: 'val_bpb',
      current: 0.998,
      target: 0.950,
      weight: 0.5,
      direction: 'lower',
    },
    {
      id: 'memory-efficiency',
      description: 'Reduce GPU memory usage',
      metric: 'peak_vram_gb',
      current: 12.0,
      target: 8.0,
      weight: 0.3,
      direction: 'lower',
    },
    {
      id: 'training-speed',
      description: 'Maximize tokens processed per second',
      metric: 'mfu_percent',
      current: 30,
      target: 50,
      weight: 0.2,
      direction: 'higher',
    },
  ],

  // ── Pre-defined research tracks (optional) ────────────────────────────
  // If omitted, the executive uses LLM to decompose goals into tracks.
  // Pre-defining gives you explicit control over what gets researched.
  tracks: [
    {
      id: 'arch-depth',
      name: 'Architecture Depth Exploration',
      description: 'Find optimal model depth vs width tradeoff for val_bpb',
      approach: 'Systematically vary num_layers and d_model in train.py. Try deeper-narrower and shallower-wider configurations.',
      metric: 'val_bpb',
      metricDirection: 'lower',
      relatedGoals: ['model-quality'],
      priority: 'critical',
      // These are autoresearch-native: the agent modifies train.py
      ml: true,
    },
    {
      id: 'optimizer-tuning',
      name: 'Optimizer & LR Schedule',
      description: 'Optimize learning rate schedule, warmup, and optimizer hyperparameters',
      approach: 'Explore Muon vs AdamW settings, warmup schedules, weight decay on different parameter groups.',
      metric: 'val_bpb',
      metricDirection: 'lower',
      relatedGoals: ['model-quality', 'training-speed'],
      priority: 'high',
      ml: true,
    },
    {
      id: 'memory-opts',
      name: 'Memory Optimization',
      description: 'Reduce peak VRAM without hurting val_bpb',
      approach: 'Try gradient checkpointing, mixed precision tweaks, batch size reduction with gradient accumulation.',
      metric: 'peak_vram_mb',
      metricDirection: 'lower',
      relatedGoals: ['memory-efficiency'],
      priority: 'high',
      ml: true,
    },
    {
      id: 'throughput',
      name: 'Training Throughput',
      description: 'Maximize MFU (model FLOPs utilization)',
      approach: 'Optimize data loading, compile settings, kernel fusion, batch sizing for hardware utilization.',
      metric: 'mfu_percent',
      metricDirection: 'higher',
      relatedGoals: ['training-speed'],
      priority: 'medium',
      ml: true,
    },
  ],

  // ── Coding agent command ──────────────────────────────────────────────
  // Which CLI to use for spawning autoresearch agents.
  // Each instance gets its own program.md and git branch.
  //
  // Options:
  //   'claude-code'     — Anthropic's Claude Code CLI
  //   'codex'           — OpenAI's Codex CLI
  //   null              — Manual mode (prints instructions, you run agents yourself)
  agentCommand: null, // Set to 'claude-code' or 'codex' for automatic agent spawning

  // ── Executive settings ────────────────────────────────────────────────
  maxConcurrentInstances: 4,    // How many autoresearch agents run simultaneously
  intervalMinutes: 15,          // How often the executive reviews the portfolio
  maxCycles: 50,                // Max executive review cycles
  experimentBudgetMinutes: 5,   // Per-experiment time budget (autoresearch default)

  // ── Paths ─────────────────────────────────────────────────────────────
  // workDir: '/path/to/workspace',  // Base directory for autoresearch clones
  // hubDir: './.executive/_hub',    // Where the hub stores state
};
