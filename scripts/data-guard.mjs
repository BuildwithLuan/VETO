#!/usr/bin/env node
// Blocks GRID starter data (or extracts of it) from entering git.
// Runs as a pre-commit hook (staged files) and in CI (all tracked files).
import { execSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const mode = process.argv[2] === '--all' ? 'all' : 'staged';
const list = mode === 'all'
  ? execSync('git ls-files', { encoding: 'utf8' })
  : execSync('git diff --cached --name-only --diff-filter=ACMR', { encoding: 'utf8' });
const files = list.split('\n').filter(Boolean);

const badExt = /\.(zst|jsonl|duckdb|parquet)$/i;
const badPath = /(^|\/)(data|grid)\//i;
// GRID event envelopes and meta CSV headers.
const markers = [
  '"seriesStateDelta"', '"includesFullState"', 'grid-started-feed',
  'title,series_id,game_id,game_number', 'title,series_id,game_id,game_number,team_id',
];
const problems = [];
for (const f of files) {
  if (badExt.test(f) || badPath.test(f)) { problems.push(`${f}: forbidden path/extension`); continue; }
  let size = 0; try { size = statSync(f).size; } catch { continue; }
  if (size > 2_000_000) { problems.push(`${f}: larger than 2 MB`); continue; }
  let text = ''; try { text = readFileSync(f, 'utf8'); } catch { continue; }
  if (f.endsWith('data-guard.mjs')) continue;
  // Synthetic fixtures declare themselves on the first line and may mimic GRID shapes.
  if (/^(#|\/\/) SYNTHETIC/.test(text)) continue;
  for (const m of markers) if (text.includes(m)) { problems.push(`${f}: contains GRID marker ${m}`); break; }
}
if (problems.length) {
  console.error('data-guard: refusing to commit possible GRID data:\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log(`data-guard: ${files.length} file(s) checked, ok`);
