#!/usr/bin/env node
/**
 * Before anything is published: what git would put in the repository must hold no source material,
 * no stored data, no secret and no one's personal address.
 *
 *   node scripts/check-publish.mjs
 *
 * "What git would publish" is every tracked file and every untracked file that .gitignore does not
 * exclude: what `git add -A` would take. CI runs this on every change (.github/workflows/ci.yml);
 * run it yourself before a first push or a release.
 *
 * It checks six things and exits 1 if any fails:
 *
 *   1. Paths and dumps. Downloaded material (corpus/), stored data (data/), settings with secrets
 *      (.env and its variants, except *.example), database dumps and backups, archives, exports,
 *      logs, keys, certificates and scratch files are never published. A dump is also recognised
 *      by the comment line pg_dump starts it with, since migrations are .sql files too.
 *   2. Ignore rules. The same kinds of path are excluded by .gitignore before they exist, so that a
 *      file made tomorrow is not published by accident. Checked with `git check-ignore`.
 *   3. Secrets. Text that has the shape of a key or token from a well-known provider, or of a
 *      private key. A line that holds a made-up value on purpose (a test) says so with the marker
 *      "secret-scan: allow".
 *   4. Your own secrets. If there is a .env here, no file may contain the value of any of its keys,
 *      secrets, tokens or passwords, in any form git would store. The values are only compared,
 *      never printed.
 *   5. Personal addresses. An e-mail address outside the reserved example domains
 *      (example.com, *.example, *.invalid, *.test, localhost) is reported, unless PUBLIC_ADDRESSES
 *      below lists it: the maintainers' contact, published on purpose.
 *   6. Data published on purpose. A dump or an archive is published only when PUBLISHED_DATA
 *      below lists it, with why, and then it must pass that entry's checks every time: no
 *      password or hash, no path or name of a machine, no address, key or e-mail, no rows of
 *      tables that hold people's activity. An archive's entries are checked by name and owner,
 *      and its text entries by the same rules.
 *
 * Findings name the file, the line and the rule, never the value found.
 */
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** Paths that are never published. Each is tested against the path relative to the repository. */
const FORBIDDEN = [
  { test: /^corpus\//, why: 'downloaded material (corpus/)' },
  { test: /(^|\/)data\//, why: 'stored data (data/: uploaded originals, pictures)' },
  { test: /(^|\/)\.env(\.[^/]*)?$/, unless: /\.example$/, why: 'settings with secrets (.env)' },
  { test: /\.(dump|pgdump|sql\.gz|bak|orig|swp|tmp)$/i, why: 'a database dump, backup or scratch file' },
  {
    test: /\.(tar|tgz|tar\.gz|tar\.xz|zip|7z|rar)$/i,
    unless: (f) => PUBLISHED_DATA.some((d) => d.path === f),
    why: 'an archive (published data must be listed in PUBLISHED_DATA)',
  },
  { test: /(^|\/)kiwi-backup-[^/]*\//, why: 'a backup (scripts/backup.sh)' },
  { test: /(^|\/)kiwi-export-[^/]*\.zip$/, why: 'an export (GET /api/export, cli export)' },
  { test: /\.log$/i, why: 'a log' },
  { test: /\.(pem|key|p12|pfx|jks|keystore)$|(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, why: 'a key or certificate' },
  { test: /\.(sqlite3?|db)$/i, why: 'a database file' },
  {
    test: /(^|\/)(node_modules|coverage|\.scratch|scratch|tmp)\//,
    why: 'installed packages, coverage or scratch output',
  },
  { test: /(^|\/)\.claude\/settings\.local\.json$/, why: 'local tool settings' },
];

/** The comment line pg_dump starts its plain-format output with. */
const DUMP_MARK = /^-- PostgreSQL database dump\s*$/m;

/** What no published data may hold, whatever it is for. */
const NEVER_IN_DATA = [
  { test: /password(?!_hash\b)/i, why: 'the word password (other than the column password_hash)' },
  { test: /scrypt\$|\$argon2|\$2[aby]\$\d\d\$/, why: 'a password hash' },
  { test: /\/(Users|home|private|tmp|var|opt|root|mnt|Volumes)\/|\b[A-Za-z]:\\/, why: 'a path of a machine' },
  { test: /\b(localhost|127\.0\.0\.1|0\.0\.0\.0)\b|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, why: 'a host address' },
  { test: /[a-z][a-z0-9+.-]*:\/\//i, why: 'an address (URL)' },
  { test: /\bsk-[A-Za-z0-9_-]{8,}|\bBearer\s+[A-Za-z0-9._-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY/, why: 'a key or token' },
  { test: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/, why: 'an e-mail address' },
  // The name of whoever runs this, and of their machine: what a dump or archive made here would carry.
  ...[userInfo().username, hostname().split('.')[0]]
    .filter((name) => name && name.length >= 4 && !/^(root|runner|admin|user|localhost)$/i.test(name))
    .map((name) => ({
      test: new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'),
      why: 'the name of this account or machine',
    })),
];

/**
 * Data published on purpose. Each file is listed with why, and with the checks it must pass on
 * every run, besides NEVER_IN_DATA. A listed file that does not exist is skipped.
 */
const PUBLISHED_DATA = [
  {
    path: 'examples/demo/sample/kiwi-demo.sql',
    why: 'the demo wiki for `pnpm demo:sample` (docs/DEMO.md), made by scripts/demo/snapshot.mts from the fictional demo corpus',
    mustNot: [
      {
        test: /^INSERT INTO public\.(sessions|oidc_logins|llm_calls|tasks|agent_events|settings|search_log|click_log|embedding_cache|usage_daily|visits_seen|removed_files) /m,
        why: 'rows of a table the sample must not carry',
      },
    ],
  },
  {
    path: 'examples/demo/sample/data.tar.gz',
    why: 'the stored files of that demo wiki (originals and the pictures taken from them), made by scripts/demo/snapshot.mts',
    archive: true,
    mustNot: [],
  },
];

/** Paths that must be ignored before they exist, and one that must not be. */
const MUST_IGNORE = [
  'corpus/any-file.pdf',
  'corpus/manifest.json',
  'data/files/ab/cd.pdf',
  '.env',
  '.env.production',
  'server/.env',
  'web/.env.local',
  'kiwi.dump',
  'kiwi-backup-20260101T000000Z/database.dump',
  'kiwi-export-2026-01-01.zip',
  'server/worker.log',
];
const MUST_PUBLISH = ['.env.example'];

/** The shapes of credentials that are worth a look wherever they appear. */
const SECRET_SHAPES = [
  { test: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY( BLOCK)?-----/, why: 'a private key' },
  { test: /\bsk-(?:or-v1-|ant-|proj-)?[A-Za-z0-9_-]{32,}/, why: 'an API key (OpenAI, OpenRouter, Anthropic style)' },
  { test: /\bAKIA[0-9A-Z]{16}\b/, why: 'an AWS access key' },
  { test: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/, why: 'a GitHub token' },
  { test: /\bAIza[0-9A-Za-z_-]{35}\b/, why: 'a Google API key' },
  { test: /\bxox[abprs]-[A-Za-z0-9-]{10,}/, why: 'a Slack token' },
  { test: /\bhf_[A-Za-z0-9]{30,}\b/, why: 'a Hugging Face token' },
  {
    test: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"`]+:(?!kiwi@|\$\{|<|\[)[^\s/@'"`]{6,}@[^\s/'"`]+/i,
    why: 'an address with a password in it',
  },
];
const ALLOW = 'secret-scan: allow';

/** E-mail addresses in these domains are made up by definition (RFC 2606 and 6761). */
const RESERVED_DOMAIN = /(^|\.)(example(\.(com|org|net))?|invalid|test|localhost)$/i;
const EMAIL = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g;
/** Addresses published on purpose: the developer's contact in the READMEs and the code of conduct. */
const PUBLIC_ADDRESSES = new Set(['dev.guardy@gmail.com']);

const problems = [];
const report = (file, line, why) => problems.push(`${file}${line ? `:${line}` : ''}  ${why}`);

// What git would publish.
const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean);

// 1. Paths.
for (const f of files) {
  const rule = FORBIDDEN.find(
    (r) => r.test.test(f) && !(r.unless && (typeof r.unless === 'function' ? r.unless(f) : r.unless.test(f))),
  );
  if (rule) report(f, 0, `must not be published: ${rule.why}`);
}

// 2. Ignore rules.
const ignored = (path) => {
  try {
    git('check-ignore', '-q', '--no-index', path);
    return true;
  } catch {
    return false;
  }
};
for (const p of MUST_IGNORE) if (!ignored(p)) report('.gitignore', 0, `does not exclude ${p}`);
for (const p of MUST_PUBLISH) if (ignored(p)) report('.gitignore', 0, `excludes ${p}, which must be published`);

// 4 (prepared). The values of this checkout's own secrets, if it has a .env. Values that are also
// in .env.example are defaults, not secrets; short values would match ordinary words.
const own = [];
if (existsSync(join(root, '.env'))) {
  const example = existsSync(join(root, '.env.example')) ? readFileSync(join(root, '.env.example'), 'utf8') : '';
  for (const line of readFileSync(join(root, '.env'), 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASS)[A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
    if (value.length >= 12 && !example.includes(value)) own.push({ name: m[1], bytes: Buffer.from(value) });
  }
}

// 3, 4 and 5: what the files say.
const MAX_BYTES = 20 * 1024 * 1024;
for (const f of files) {
  const path = join(root, f);
  // Measured and read through one handle: the file checked is the file read.
  let fd;
  try {
    fd = openSync(path, 'r');
  } catch {
    continue; // deleted in the working tree
  }
  let data;
  try {
    const size = fstatSync(fd).size;
    if (size > MAX_BYTES) {
      report(
        f,
        0,
        `is ${(size / 1024 / 1024).toFixed(0)} MB: too large to check; a file this size is rarely source code`,
      );
      continue;
    }
    data = readFileSync(fd);
  } finally {
    closeSync(fd);
  }
  for (const s of own) if (data.includes(s.bytes)) report(f, 0, `contains the value of ${s.name} from your .env`);
  const listed = PUBLISHED_DATA.find((d) => d.path === f);
  if (listed) checkPublishedData(f, data, listed);
  else if (DUMP_MARK.test(data.subarray(0, 4096).toString('latin1')))
    report(f, 0, 'must not be published: a database dump (list it in PUBLISHED_DATA if it is meant to be)');
  // Text only from here: a NUL in the first 8 kB means a binary file.
  if (data.subarray(0, 8192).includes(0)) continue;
  const lines = data.toString('utf8').split('\n');
  lines.forEach((text, i) => {
    if (text.includes(ALLOW)) return;
    for (const s of SECRET_SHAPES) if (s.test.test(text)) report(f, i + 1, `looks like ${s.why}`);
    for (const m of text.matchAll(EMAIL)) {
      if (!RESERVED_DOMAIN.test(m[1]) && !PUBLIC_ADDRESSES.has(m[0].toLowerCase()))
        report(f, i + 1, 'has an e-mail address outside the example domains');
    }
  });
}

/** Data published on purpose: every line of it against NEVER_IN_DATA and the entry's own rules. */
function checkPublishedData(f, data, entry) {
  const rules = [...NEVER_IN_DATA, ...entry.mustNot];
  const checkText = (where, text) => {
    const found = new Map();
    text.split('\n').forEach((line, i) => {
      for (const r of rules) if (r.test.test(line)) (found.get(r) ?? found.set(r, []).get(r)).push(i + 1);
    });
    // Where, never what: the rule and the first lines it matched.
    for (const [r, at] of found)
      report(
        where,
        at[0],
        `published data must not hold ${r.why}${at.length > 1 ? ` (${at.length} lines; also ${at.slice(1, 4).join(', ')}${at.length > 4 ? ', …' : ''})` : ''}`,
      );
  };
  if (!entry.archive) return checkText(f, data.toString('utf8'));
  let tar;
  try {
    tar = gunzipSync(data);
  } catch {
    return report(f, 0, 'is listed as a gzip-compressed tar archive and is not one');
  }
  // A tar file is 512-byte headers, each followed by its entry's content in 512-byte blocks.
  const field = (h, at, len) =>
    h
      .subarray(at, at + len)
      .toString('utf8')
      .replace(/\0.*$/s, '');
  for (let at = 0; at + 512 <= tar.length; ) {
    const h = tar.subarray(at, at + 512);
    if (h.every((b) => b === 0)) break;
    const name = [field(h, 345, 155), field(h, 0, 100)].filter(Boolean).join('/');
    const size = parseInt(field(h, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    const where = `${f}:${name}`;
    if (field(h, 265, 32) || field(h, 297, 32))
      report(where, 0, 'published data must not hold the name of the account that made it (archive owner)');
    if (/^\//.test(name) || /(^|\/)\.\.(\/|$)/.test(name))
      report(where, 0, 'published data must not hold an absolute path or a path out of the archive');
    if (/(^|\/)\._[^/]/.test(name))
      report(
        where,
        0,
        'published data must not hold macOS resource files (._*); make the archive with COPYFILE_DISABLE=1',
      );
    const content = tar.subarray(at + 512, at + 512 + size);
    // Extended headers and long names are text that travels with an entry; check them as text too.
    if (/[xgLK]/.test(type) || (type === '0' && /\.(json|md|txt|csv|ya?ml|html?|xml|sql)$/i.test(name)))
      checkText(where, content.toString('utf8'));
    at += 512 + Math.ceil(size / 512) * 512;
  }
}

if (problems.length) {
  console.error(`${problems.length} problem(s) in what git would publish (${files.length} files):\n`);
  for (const p of problems) console.error(`  ${p}`);
  console.error(
    `\nMove the file out of the repository or add it to .gitignore; for a made-up value in a test, mark its line "${ALLOW}".`,
  );
  process.exit(1);
}
console.log(
  `publish check: ${files.length} files, no data, secrets or personal addresses found${own.length ? ` (compared with ${own.length} secret values from .env)` : ''}`,
);
