#!/usr/bin/env node
/**
 * §33: no keys or secrets in the app bundle. Scans an `expo export` output directory
 * (Hermes bytecode and assets) for private keys, cloud credentials and server-side
 * secret names. Usage: node scripts/scan-bundle.mjs <dir>. Exit 1 on any finding.
 */
import fs from 'node:fs';
import path from 'node:path';

const PATTERNS = [
  ['PEM private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/],
  ['Google service account', /"type"\s*:\s*"service_account"|private_key_id/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['Stripe/secret-style key', /\bsk_(?:live|test)_[A-Za-z0-9]{16,}\b/],
  ['Postgres URL', /postgres(?:ql)?:\/\/[^\s"']+/],
  // Server-only settings: their names must never be compiled into the app.
  ['server secret name', /\b(?:SKY_SERVER_SECRET|SKY_KT_SIGNING_KEY(?!_PUBLIC)|SKY_KT_VRF_KEY|SKY_FCM_SERVICE_ACCOUNT|SKY_APNS_KEY|DATABASE_URL|MIGRATE_DATABASE_URL)\b/],
  // The public development KT key seeds are server-side only.
  ['KT development seed', /SKY-KT development (?:signing|VRF) key/],
];

function* files(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else yield p;
  }
}

const dir = process.argv[2];
if (!dir || !fs.existsSync(dir)) { console.error('usage: scan-bundle.mjs <export dir>'); process.exit(2); }
let scanned = 0, bytes = 0;
const findings = [];
for (const f of files(dir)) {
  const text = fs.readFileSync(f).toString('latin1');
  scanned++; bytes += text.length;
  for (const [what, re] of PATTERNS) {
    const m = text.match(re);
    if (m) findings.push(`${path.relative(dir, f)}: ${what} (${m[0].slice(0, 40)}…)`);
  }
}
if (!fs.readdirSync(dir, { recursive: true }).some((f) => /\.(hbc|js)$/.test(String(f)))) {
  console.error('no JavaScript bundle found: is this an expo export directory?'); process.exit(2);
}
console.log(`scanned ${scanned} files, ${(bytes / 1e6).toFixed(1)} MB`);
if (findings.length) { console.error(findings.join('\n')); process.exit(1); }
console.log('no secrets found');
