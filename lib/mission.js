// mission.js — Goal decomposition and mission planning
//
// The executive's first job: translate business goals into research tracks.
// Each track becomes an autoresearch-style instance running its own loop.

const { generateText } = require('./ai');

/**
 * Decompose high-level business goals into concrete research tracks.
 *
 * @param {object} config — executive config
 * @param {Array} config.goals — business goals with metrics
 * @param {Array} [config.tracks] — pre-defined tracks (optional)
 * @param {object} [hubSnapshot] — current hub state for context
 * @returns {Array} research tracks to spawn
 */
async function decomposeGoals(config, hubSnapshot = null) {
  // If tracks are pre-defined, use them directly
  if (config.tracks && config.tracks.length > 0) {
    return config.tracks.map(track => ({
      ...track,
      goals: findRelatedGoals(track, config.goals),
      status: 'pending',
    }));
  }

  // Otherwise, use LLM to decompose goals into tracks
  const goalsDesc = config.goals.map(g =>
    `- ${g.id}: ${g.description || g.metric} (current: ${g.current}, target: ${g.target}, weight: ${g.weight})`
  ).join('\n');

  const contextBlock = hubSnapshot
    ? `\nCURRENT STATE:\n${JSON.stringify(hubSnapshot.instances?.map(i => ({
        id: i.id, status: i.status, recentResults: i.recentResults?.slice(-3),
      })), null, 2)}`
    : '';

  const prompt = `You are a research director planning parallel optimization tracks for a business.

BUSINESS GOALS:
${goalsDesc}

DOMAIN: ${config.name || 'Unknown'}
${config.domainContext ? `CONTEXT: ${config.domainContext}` : ''}
${contextBlock}

CONSTRAINTS:
- Max ${config.maxConcurrentInstances || 4} parallel tracks
- Each track must have a clear, measurable metric
- Each track should be INDEPENDENT enough to run in parallel
- Prefer tracks that can make progress in ${config.experimentBudgetMinutes || 5} minute increments

Decompose these goals into concrete research tracks. Each track will get its own autoresearch-style loop (modify code → run experiment → measure → keep/discard).

Return JSON:
{
  "rationale": "1-2 sentences on decomposition strategy",
  "tracks": [
    {
      "id": "short-slug",
      "name": "Human-readable name",
      "description": "What this track optimizes",
      "metric": "What to measure (lower/higher is better)",
      "metricDirection": "lower" | "higher",
      "relatedGoals": ["goal-id-1"],
      "approach": "How the autoresearch loop should approach this",
      "files": ["which files to modify"],
      "experimentCommand": "command to run each experiment",
      "priority": "critical" | "high" | "medium"
    }
  ]
}`;

  const raw = await generateText(
    'You are a research director who decomposes business goals into parallel optimization tracks. Return ONLY valid JSON.',
    prompt,
    { temperature: 0.4, json: true, maxTokens: 4000 }
  );

  try {
    const parsed = JSON.parse(raw);
    return (parsed.tracks || []).map(track => ({
      ...track,
      type: 'autoresearch',
      status: 'pending',
    }));
  } catch {
    console.error('Failed to parse mission decomposition');
    return [];
  }
}

/**
 * Re-decompose when all tracks have plateaued. Generates fresh approaches.
 */
async function redecompose(config, hubSnapshot, previousTracks) {
  const prevDesc = previousTracks.map(t => {
    const results = hubSnapshot?.instances?.find(i => i.id === t.id)?.recentResults || [];
    const best = results.length > 0
      ? Math.min(...results.map(r => r.metric || Infinity))
      : 'no results';
    return `- ${t.id}: ${t.description} → best metric: ${best}, status: ${t.status}`;
  }).join('\n');

  const prompt = `You are a research director. ALL current research tracks have plateaued.

BUSINESS GOALS:
${config.goals.map(g => `- ${g.id}: ${g.description || g.metric} (current: ${g.current}, target: ${g.target})`).join('\n')}

PLATEAUED TRACKS:
${prevDesc}

HUB DISCUSSION (recent insights):
${(hubSnapshot?.channels?.discussion || []).slice(-10).map(m => `- [${m.author}] ${m.text}`).join('\n') || 'None'}

Generate ENTIRELY NEW approaches. Do NOT repeat what was tried before. Think orthogonally:
- Different algorithmic approaches
- Different problem framings
- Combining insights from multiple tracks
- Attacking the problem from a different angle

Return JSON with same schema as before (tracks array with id, name, description, metric, etc.)`;

  const raw = await generateText(
    'You are a research director generating fresh approaches after previous ones plateaued. Return ONLY valid JSON.',
    prompt,
    { temperature: 0.7, json: true, maxTokens: 4000 }
  );

  try {
    const parsed = JSON.parse(raw);
    return (parsed.tracks || []).map(track => ({
      ...track,
      type: 'autoresearch',
      status: 'pending',
      generation: (previousTracks[0]?.generation || 1) + 1,
    }));
  } catch {
    return [];
  }
}

/**
 * Score how well current instance results map to business goals.
 */
function scoreGoalProgress(goals, hubSnapshot) {
  return goals.map(goal => {
    const relatedInstances = (hubSnapshot?.instances || []).filter(inst =>
      inst.relatedGoals?.includes(goal.id) || inst.id.includes(goal.id)
    );

    // Find best metric across related instances
    let bestMetric = goal.current;
    for (const inst of relatedInstances) {
      const results = inst.recentResults || [];
      for (const r of results) {
        if (r.metric != null) {
          if (goal.direction === 'lower') {
            bestMetric = Math.min(bestMetric, r.metric);
          } else {
            bestMetric = Math.max(bestMetric, r.metric);
          }
        }
      }
    }

    const range = Math.abs(goal.target - goal.current);
    const progress = range > 0
      ? Math.min(1, Math.abs(bestMetric - goal.current) / range)
      : 0;

    return {
      goalId: goal.id,
      current: bestMetric,
      target: goal.target,
      progress: parseFloat(progress.toFixed(3)),
      onTrack: progress >= 0.3,
      relatedInstances: relatedInstances.map(i => i.id),
    };
  });
}

function findRelatedGoals(track, goals) {
  if (track.relatedGoals) return track.relatedGoals;
  return goals
    .filter(g => track.id.includes(g.id) || track.description?.includes(g.id))
    .map(g => g.id);
}

module.exports = { decomposeGoals, redecompose, scoreGoalProgress };
