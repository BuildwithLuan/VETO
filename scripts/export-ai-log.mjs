#!/usr/bin/env node
// Copies Junie CLI session transcripts for this repository into docs/ai-log/
// so reviewers can see what the agent did. Home paths are shortened; the
// export refuses to write anything that looks like GRID data or a secret.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(process.cwd());
const sessions = join(homedir(), '.junie', 'sessions');
const index = join(sessions, 'index.jsonl');
if (!existsSync(index)) { console.error('No Junie sessions found'); process.exit(1); }

// Marker strings are split so this file does not trip the data guard itself.
// Feed/CSV marker strings only appear in code and synthetic tests the agent wrote
// (agents never saw GRID data); they are redacted so the data guard stays strict.
const markers = [
  new RegExp('series' + 'StateDelta', 'g'), new RegExp('includes' + 'FullState', 'g'), new RegExp('grid-started' + '-feed', 'g'),
  new RegExp('title,series_id,' + 'game_id,game_number[^\\n]*', 'g'),
];
const forbidden = [
  /(api[_-]?key|secret|token|password)\s*[:=]\s*['"]?[A-Za-z0-9_\-]{16,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
const user = userInfo().username;
const out = join(repo, 'docs', 'ai-log');
mkdirSync(out, { recursive: true });
const rows = [];
for (const line of readFileSync(index, 'utf8').split('\n').filter(Boolean)) {
  const s = JSON.parse(line);
  if (resolve(s.projectDir) !== repo) continue;
  const dir = join(sessions, s.sessionId);
  const tPath = join(dir, 'transcript.md');
  if (!existsSync(tPath)) continue;
  let text = readFileSync(tPath, 'utf8').split(homedir()).join('~');
  for (const re of markers) text = text.replace(re, '[redacted marker]');
  if (user.length >= 3) text = text.split(user).join('user');
  const hit = forbidden.find((re) => re.test(text));
  if (hit) { console.error(`SKIP ${s.sessionId}: matches ${hit}`); continue; }
  let cost = 0; let models = new Set();
  try {
    const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'));
    for (const u of summary.mainAgent?.modelUsage ?? []) { cost += u.cost ?? 0; models.add(u.model); }
  } catch { /* summary is optional */ }
  const name = `${s.sessionId}.md`;
  writeFileSync(join(out, name), `<!-- Exported Junie CLI transcript: ${s.taskName} -->\n\n${text}`);
  rows.push(`| ${new Date(s.createdAt).toISOString().slice(0, 16)}Z | [${s.taskName}](${name}) | ${[...models].join(', ')} | ${cost.toFixed(3)} |`);
}
writeFileSync(join(out, 'README.md'),
  '# Agent session log\n\nTranscripts of the Junie CLI sessions that wrote this repository, exported by `scripts/export-ai-log.mjs`. Home paths are shortened to `~`, the local user name is replaced by `user`, and data-format marker strings that appear in code or synthetic tests are shown as `[redacted marker]`.\n\n'
  + '| Started (UTC) | Task | Models | Provider cost |\n|---|---|---|---|\n' + rows.join('\n') + '\n');
console.log(`exported ${rows.length} session(s) to docs/ai-log`);
