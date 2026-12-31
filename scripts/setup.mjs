// Puts Hisaab online on Cloudflare's free plan. Safe to run again at any time.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.chdir(join(import.meta.dirname, '..'));
const WRANGLER = join('node_modules', 'wrangler', 'bin', 'wrangler.js');
const NO_ID = '00000000-0000-0000-0000-000000000000';
const step = (s) => console.log(`\n==> ${s}`);

function run(args, { quiet = false, input, env } = {}) {
  const r = spawnSync(process.execPath, [WRANGLER, ...args], {
    stdio: quiet ? [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] : 'inherit', input, encoding: 'utf8', env: { ...process.env, ...env },
  });
  return { ok: r.status === 0, out: `${r.stdout || ''}`, err: `${r.stderr || ''}` };
}
function must(result, message) {
  if (!result.ok) { console.error(`\n${result.out}${result.err}\n${message}`); process.exit(1); }
  return result;
}
const parseJson = (s) => JSON.parse(s.slice(s.search(/[[{]/)));

if (!existsSync(WRANGLER)) { console.error('Run "npm install" first.'); process.exit(1); }

step('Checking your Cloudflare login');
const who = run(['whoami'], { quiet: true });
if (!who.ok || /not (authenticated|logged in)/i.test(who.out + who.err)) must(run(['login']), 'Login did not finish. Run "npm run setup" again.');

step('Preparing the database');
const config = readFileSync('wrangler.jsonc', 'utf8');
if (config.includes(NO_ID)) {
  const find = () => parseJson(must(run(['d1', 'list', '--json'], { quiet: true }), 'Could not read your databases.').out).find((d) => d.name === 'hisaab-db');
  let db = find();
  if (!db) {
    must(run(['d1', 'create', 'hisaab-db', '--location', 'apac'], { quiet: true }), 'Could not create the database.');
    db = find();
  }
  if (!db) { console.error('The database was created but could not be found. Run this again.'); process.exit(1); }
  writeFileSync('wrangler.jsonc', config.replace(NO_ID, db.uuid));
}
must(run(['d1', 'migrations', 'apply', 'hisaab-db', '--remote']), 'Could not set up the database tables.');

step('Uploading the app');
const dir = mkdtempSync(join(tmpdir(), 'hisaab-'));
const outFile = join(dir, 'out.ndjson');
must(run(['deploy'], { env: { WRANGLER_OUTPUT_FILE_PATH: outFile } }), 'Upload failed. Fix the problem above and run "npm run setup" again.');
const deployed = existsSync(outFile)
  ? readFileSync(outFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.type === 'deploy') : null;
rmSync(dir, { recursive: true, force: true });

step('Saving the secret keys');
const existing = parseJson(must(run(['secret', 'list', '--format', 'json'], { quiet: true }), 'Could not read the saved secrets.').out).map((s) => s.name);
// The setup code only works until the first account exists, so a fresh one each time is harmless.
const secrets = { SETUP_CODE: randomBytes(16).toString('hex') };
// PEPPER must never change: every password check depends on it.
if (!existing.includes('PEPPER')) secrets.PEPPER = randomBytes(32).toString('hex');
must(run(['secret', 'bulk'], { quiet: true, input: JSON.stringify(secrets) }), 'Could not save the secrets.');

const target = deployed?.targets?.find((t) => /workers\.dev/.test(t)) || deployed?.targets?.[0] || '<the address shown above>';
const url = (/^(https?:|<)/.test(target) ? target : `https://${target}`).replace(/\/$/, '');
console.log(`
Hisaab is online: ${url}

If this is your first time, open this private link to create your account:

  ${url}/#setup=${secrets.SETUP_CODE}

The link stops working once the first account exists. It can take a minute to become active.
In the Android app, paste the same link on the first screen.`);
