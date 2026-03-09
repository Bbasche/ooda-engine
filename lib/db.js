// db.js — Skill memory storage (SQLite)
// Stores learned patterns that persist across OODA runs.

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.OODA_DB_PATH || path.join(process.cwd(), 'skills.db');

let _db;
function getDb() {
  if (!_db) {
    _db = new Database(DB_PATH);
    _db.pragma('journal_mode = WAL');
    _db.exec(`
      CREATE TABLE IF NOT EXISTS skills (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        domain TEXT NOT NULL,
        pattern TEXT NOT NULL,
        confidence REAL DEFAULT 0.5,
        evidence_count INTEGER DEFAULT 1,
        conditions TEXT,
        recommendation TEXT,
        source TEXT DEFAULT 'observation',
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_skills_domain ON skills(domain);
      CREATE INDEX IF NOT EXISTS idx_skills_pattern ON skills(domain, pattern);
    `);
  }
  return _db;
}

function loadSkills(domain, conditions = {}) {
  const db = getDb();
  let rows = db.prepare('SELECT * FROM skills WHERE domain = ? ORDER BY confidence DESC').all(domain);

  // Filter by conditions if provided
  if (conditions.category) {
    rows = rows.filter(row => {
      if (!row.conditions) return true; // No conditions = applies to all
      try {
        const cond = JSON.parse(row.conditions);
        return !cond.category || cond.category === conditions.category;
      } catch { return true; }
    });
  }

  return rows;
}

function findSkill(domain, pattern) {
  const db = getDb();
  return db.prepare('SELECT * FROM skills WHERE domain = ? AND pattern = ?').get(domain, pattern);
}

function insertSkill(data) {
  const db = getDb();
  return db.prepare(`
    INSERT INTO skills (domain, pattern, confidence, evidence_count, conditions, recommendation, source)
    VALUES (@domain, @pattern, @confidence, @evidence_count, @conditions, @recommendation, @source)
  `).run(data);
}

function updateSkill(id, updates) {
  const db = getDb();
  const sets = Object.entries(updates).map(([k]) => `${k} = @${k}`).join(', ');
  return db.prepare(`UPDATE skills SET ${sets}, updated_at = datetime('now') WHERE id = @id`).run({ ...updates, id });
}

module.exports = { loadSkills, findSkill, insertSkill, updateSkill, getDb };
