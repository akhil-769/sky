#!/usr/bin/env node
/**
 * npm audit gate for shipped dependencies: fails on any high or critical advisory
 * unless it is triaged in tools/npm-audit/triage.json (with a reason and a review date
 * that hasn't passed). Moderate findings are listed but don't fail the build.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

let raw;
try {
  raw = execFileSync('npm', ['audit', '--omit=dev', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
} catch (e) {
  raw = e.stdout; // npm audit exits non-zero when it finds anything
}
const report = JSON.parse(raw);
const triage = JSON.parse(fs.readFileSync(new URL('../tools/npm-audit/triage.json', import.meta.url))).advisories;
const today = new Date().toISOString().slice(0, 10);
const seen = new Map();
for (const v of Object.values(report.vulnerabilities ?? {})) {
  for (const via of v.via) {
    if (typeof via !== 'object') continue;
    const id = String(via.url ?? '').split('/').pop();
    seen.set(id, { pkg: via.name, severity: via.severity, title: via.title });
  }
}
let failed = false;
for (const [id, a] of [...seen].sort()) {
  const t = triage[id];
  const blocking = a.severity === 'high' || a.severity === 'critical';
  let note = '';
  if (blocking && !t) { note = '  ← untriaged'; failed = true; }
  else if (t && t.until < today) { note = `  ← triage expired ${t.until}`; failed = true; }
  else if (t) note = `  (triaged until ${t.until})`;
  console.log(`${a.severity.padEnd(8)} ${a.pkg} ${id}: ${a.title}${note}`);
}
for (const id of Object.keys(triage)) if (!seen.has(id)) console.log(`note: ${id} is triaged but no longer reported; remove it`);
console.log(failed ? '\nnpm audit gate: FAILED' : `\nnpm audit gate: ok (${seen.size} advisories, none untriaged at high/critical)`);
process.exit(failed ? 1 : 0);
