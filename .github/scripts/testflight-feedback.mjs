#!/usr/bin/env node
// Downloads TestFlight feedback (crash reports and screenshot feedback) and recent Xcode Cloud
// builds from the App Store Connect API into OUT_DIR, as files a person or Claude can read.
//
// Environment:
//   ASC_KEY_ID, ASC_ISSUER_ID   App Store Connect API key (Users and Access > Integrations)
//   ASC_PRIVATE_KEY             contents of AuthKey_<ASC_KEY_ID>.p8
//   APP_BUNDLE_ID               default io.github.ashutosh-singh-us.pdfstudio
//   OUT_DIR                     default ./feedback
//
// Feedback contains testers' emails and comments, so this script never prints them: write OUT_DIR
// only to a private place. It prints counts and API error titles only.
//
// Output:
//   README.md                         newest crashes and feedback, with links
//   builds.md                         last 20 Xcode Cloud builds; errors for failed ones
//   crashes/<date>_<id>/              info.json, crash.txt (full log), summary.md (crashed thread)
//   screenshots/<date>_<id>/          info.json, screenshot-N.<ext>
// Existing folders are kept, so a report is downloaded once.

import { createSign } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';

const API = (process.env.ASC_API_BASE || 'https://api.appstoreconnect.apple.com').replace(/\/$/, '');
const KEY_ID = need('ASC_KEY_ID');
const ISSUER = need('ASC_ISSUER_ID');
const PRIVATE_KEY = need('ASC_PRIVATE_KEY').replace(/\\n/g, '\n');
const BUNDLE_ID = process.env.APP_BUNDLE_ID || 'io.github.ashutosh-singh-us.pdfstudio';
const OUT = process.env.OUT_DIR || 'feedback';

function need(name) {
  const v = process.env[name];
  if (!v) { console.error(`Missing ${name}.`); process.exit(2); }
  return v;
}

// ---- App Store Connect API ------------------------------------------------------------------

const b64url = (buf) => Buffer.from(buf).toString('base64url');
let token = { value: '', made: 0 };
function jwt() {
  const now = Math.floor(Date.now() / 1000);
  if (token.value && now - token.made < 900) return token.value;
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: KEY_ID, typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ iss: ISSUER, iat: now, exp: now + 1200, aud: 'appstoreconnect-v1' }));
  const signer = createSign('SHA256');
  signer.update(`${header}.${payload}`);
  let sig;
  try { sig = signer.sign({ key: PRIVATE_KEY, dsaEncoding: 'ieee-p1363' }); }
  catch { throw new Error('ASC_PRIVATE_KEY is not a valid .p8 key: paste the whole file, BEGIN and END lines included.'); }
  token = { value: `${header}.${payload}.${b64url(sig)}`, made: now };
  return token.value;
}

class ApiError extends Error {
  constructor(status, path, body) {
    const e = body?.errors?.[0];
    super(`${status} on ${path.split('?')[0]}${e ? `: ${e.title}${e.detail ? ` (${e.detail})` : ''}` : ''}`);
    this.status = status;
  }
}

async function get(pathOrUrl) {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : API + pathOrUrl;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${jwt()}` } });
    if (res.status === 429 && attempt < 4) { await sleep(attempt * 5000); continue; }
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, url.replace(API, ''), body);
    return body;
  }
}

// All pages of a list; `included` resources are merged into one map by type/id.
async function getAll(path, max = 1000) {
  const data = [], included = new Map();
  let next = path;
  while (next && data.length < max) {
    const page = await get(next);
    data.push(...(page.data || []));
    for (const r of page.included || []) included.set(`${r.type}/${r.id}`, r);
    next = page.links?.next;
  }
  return { data, included };
}

// Try a request with extra query parameters, and without them if the API rejects them.
async function getAllWithFallback(path, extra) {
  try { return await getAll(`${path}${path.includes('?') ? '&' : '?'}${extra}`); }
  catch (e) { if (e.status === 400) return getAll(path); throw e; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = (p) => access(p).then(() => true, () => false);

// ---- Feedback ---------------------------------------------------------------------------------

function folderName(item) {
  const d = (item.attributes?.createdDate || '').replace(/[-:]/g, '').replace('T', '_').slice(0, 13);
  return `${d || 'undated'}_${item.id.replace(/[^A-Za-z0-9_-]/g, '')}`;
}

function buildVersion(item, included) {
  const rel = item.relationships?.build?.data;
  const b = rel && included.get(`builds/${rel.id}`);
  return b?.attributes?.version || null;
}

// The useful part of an Apple crash log: what happened and the crashed thread's stack.
export function summarizeCrash(log) {
  const lines = log.split('\n');
  const field = (name) => lines.find((l) => l.startsWith(name + ':'))?.slice(name.length + 1).trim() || '';
  const out = [];
  for (const f of ['Version', 'Hardware Model', 'OS Version', 'Date/Time', 'Exception Type', 'Exception Codes',
    'Exception Reason', 'Termination Reason', 'Triggered by Thread']) {
    const v = field(f);
    if (v) out.push(`- **${f}:** ${v}`);
  }
  const asi = log.match(/Application Specific Information:\n([\s\S]*?)\n\n/);
  if (asi) out.push('', '**Application Specific Information:**', '```', asi[1].trim(), '```');
  const start = lines.findIndex((l) => /^Thread \d+ Crashed:/.test(l));
  if (start >= 0) {
    const frames = [];
    for (let i = start; i < lines.length && lines[i].trim() !== ''; i++) frames.push(lines[i]);
    out.push('', '```', ...frames.slice(0, 41), '```');
  }
  return {
    text: out.join('\n'),
    exception: field('Exception Type') || field('Termination Reason') || '',
    topFrame: (() => {
      // First frame in the app itself, which is usually where to look.
      const app = field('Process').split(' ')[0];
      if (start < 0) return '';
      for (let i = start + 1; i < lines.length && lines[i].trim(); i++) {
        const m = lines[i].match(/^\d+\s+(\S+)\s+0x[0-9a-f]+\s+(.*)$/);
        if (m && app && m[1] === app) return m[2].replace(/\s*\+\s*\d+\s*(\(|$)/, ' $1').trim();
      }
      return '';
    })(),
  };
}

async function fetchCrashes(appId) {
  const { data, included } = await getAllWithFallback(
    `/v1/apps/${appId}/betaFeedbackCrashSubmissions?limit=50`, 'include=build&fields[builds]=version');
  let added = 0;
  for (const item of data) {
    const dir = join(OUT, 'crashes', folderName(item));
    const old = await readFile(join(dir, 'info.json'), 'utf8').then(JSON.parse, () => null);
    if (old && !old.logMissing) continue; // done; a report without its log is tried again
    await mkdir(dir, { recursive: true });
    let log = '';
    try { log = (await get(`/v1/betaFeedbackCrashSubmissions/${item.id}/crashLog`)).data?.attributes?.logText || ''; }
    catch (e) { console.warn(`Crash log for one report: ${e.message}`); }
    if (old && !log) continue;
    const summary = log ? summarizeCrash(log) : { text: '_No crash log was available yet._', exception: '', topFrame: '' };
    const build = buildVersion(item, included) || log.match(/^Version:\s+\S+\s+\((\S+)\)/m)?.[1] || null;
    const info = { id: item.id, build, ...item.attributes,
      exception: summary.exception, topFrame: summary.topFrame, ...(log ? {} : { logMissing: true }) };
    if (log) await writeFile(join(dir, 'crash.txt'), log);
    await writeFile(join(dir, 'summary.md'), `# Crash ${info.createdDate || ''}\n\n` + describe(info) + '\n\n' + summary.text + '\n');
    await writeFile(join(dir, 'info.json'), JSON.stringify(info, null, 2) + '\n');
    added++;
  }
  return { total: data.length, added };
}

async function fetchScreenshots(appId) {
  const { data, included } = await getAllWithFallback(
    `/v1/apps/${appId}/betaFeedbackScreenshotSubmissions?limit=50`, 'include=build&fields[builds]=version');
  let added = 0;
  for (const item of data) {
    const dir = join(OUT, 'screenshots', folderName(item));
    if (await exists(join(dir, 'info.json'))) continue;
    await mkdir(dir, { recursive: true });
    const shots = item.attributes?.screenshots || [];
    const files = [];
    for (const [i, s] of shots.entries()) {
      if (!s?.url) continue;
      try {
        const res = await fetch(s.url);
        if (!res.ok) throw new Error(String(res.status));
        const type = res.headers.get('content-type') || '';
        const name = `screenshot-${i + 1}.${type.includes('png') ? 'png' : type.includes('heic') ? 'heic' : 'jpg'}`;
        await writeFile(join(dir, name), Buffer.from(await res.arrayBuffer()));
        files.push(name);
      } catch (e) { console.warn(`Screenshot download failed (${e.message}).`); }
    }
    const { screenshots, ...attrs } = item.attributes || {};
    const info = { id: item.id, build: buildVersion(item, included), ...attrs, files };
    await writeFile(join(dir, 'info.json'), JSON.stringify(info, null, 2) + '\n');
    added++;
  }
  return { total: data.length, added };
}

function describe(i) {
  return [
    `- **Build:** ${i.build || 'unknown'}`,
    `- **Device:** ${[i.deviceModel, i.deviceFamily].filter(Boolean).join(', ') || 'unknown'}, iOS ${i.osVersion || '?'}`,
    i.appUptimeInMilliseconds != null ? `- **App running for:** ${Math.round(i.appUptimeInMilliseconds / 1000)} s` : null,
    i.email ? `- **Tester:** ${i.email}` : null,
    i.comment ? `- **Comment:** ${i.comment}` : null,
  ].filter(Boolean).join('\n');
}

// ---- Xcode Cloud ------------------------------------------------------------------------------

async function fetchBuilds(appId) {
  let product;
  try { product = (await get(`/v1/apps/${appId}/ciProduct`)).data; }
  catch (e) { if (e.status === 404) return { text: '_Xcode Cloud isn\'t set up for this app yet._\n', count: 0 }; throw e; }
  let runs;
  try { runs = (await get(`/v1/ciProducts/${product.id}/buildRuns?limit=20&sort=-number`)).data; }
  catch (e) { if (e.status !== 400) throw e; runs = (await get(`/v1/ciProducts/${product.id}/buildRuns?limit=200`)).data; }
  runs = runs.sort((a, b) => (b.attributes.number || 0) - (a.attributes.number || 0)).slice(0, 20);

  const rows = ['| # | Started (UTC) | Commit | Progress | Result |', '|---|---|---|---|---|'];
  const details = [];
  for (const r of runs) {
    const a = r.attributes;
    const sha = a.sourceCommit?.commitSha?.slice(0, 7) || '';
    const msg = (a.sourceCommit?.message || '').split('\n')[0].replace(/\|/g, '\\|').slice(0, 60);
    rows.push(`| ${a.number} | ${(a.startedDate || a.createdDate || '').replace('T', ' ').slice(0, 16)} | \`${sha}\` ${msg} | ${a.executionProgress || ''} | ${a.completionStatus || ''} |`);
    if (!['FAILED', 'ERRORED'].includes(a.completionStatus)) continue;
    const lines = [`### Build ${a.number}: ${a.completionStatus} (\`${sha}\`)`];
    try {
      for (const act of (await get(`/v1/ciBuildRuns/${r.id}/actions`)).data) {
        const aa = act.attributes;
        lines.push(`- **${aa.name || aa.actionType}:** ${aa.completionStatus || aa.executionProgress || ''}`);
        if (!['FAILED', 'ERRORED'].includes(aa.completionStatus)) continue;
        const issues = (await get(`/v1/ciBuildActions/${act.id}/issues?limit=50`)).data;
        for (const is of issues.filter((x) => x.attributes.issueType !== 'WARNING').slice(0, 30)) {
          const ia = is.attributes, src = ia.fileSource;
          lines.push(`  - ${ia.issueType}${ia.category ? ` (${ia.category})` : ''}: ${ia.message}${src?.path ? ` — \`${src.path}${src.lineNumber ? ':' + src.lineNumber : ''}\`` : ''}`);
        }
      }
    } catch (e) { lines.push(`- Couldn't read details: ${e.message}`); }
    details.push(lines.join('\n'));
  }
  const text = [rows.join('\n'), details.length ? '\n## Failed builds\n\n' + details.join('\n\n') : ''].join('\n') + '\n';
  return { text, count: runs.length };
}

// ---- Index --------------------------------------------------------------------------------------

async function readInfos(sub) {
  const dir = join(OUT, sub);
  if (!(await exists(dir))) return [];
  const out = [];
  for (const name of await readdir(dir)) {
    try { out.push({ name, ...JSON.parse(await readFile(join(dir, name, 'info.json'), 'utf8')) }); } catch {}
  }
  return out.sort((a, b) => String(b.createdDate).localeCompare(String(a.createdDate)));
}

const cell = (s, n = 80) => String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, n);

async function writeIndex() {
  const crashes = await readInfos('crashes'), shots = await readInfos('screenshots');
  const md = [
    '# PDF Studio: TestFlight feedback',
    '',
    `Updated ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC by the TestFlight feedback workflow in pdf-studio.`,
    `${crashes.length} crash reports, ${shots.length} screenshot feedback. Xcode Cloud builds: [builds.md](builds.md).`,
    '',
    '## Crash reports',
    '',
    '| Date (UTC) | Build | Device | iOS | Exception | First app frame | Comment |',
    '|---|---|---|---|---|---|---|',
    ...crashes.map((c) => `| [${cell(c.createdDate, 16).replace('T', ' ')}](crashes/${c.name}/summary.md) | ${cell(c.build)} | ${cell(c.deviceModel)} | ${cell(c.osVersion)} | ${cell(c.exception, 40)} | ${cell(c.topFrame, 70)} | ${cell(c.comment)} |`),
    '',
    '## Screenshot feedback',
    '',
    '| Date (UTC) | Build | Device | iOS | Comment |',
    '|---|---|---|---|---|',
    ...shots.map((s) => `| [${cell(s.createdDate, 16).replace('T', ' ')}](screenshots/${s.name}/) | ${cell(s.build)} | ${cell(s.deviceModel)} | ${cell(s.osVersion)} | ${cell(s.comment, 120)} |`),
    '',
  ].join('\n');
  await writeFile(join(OUT, 'README.md'), md);
}

// ---- Main ---------------------------------------------------------------------------------------

async function main() {
  await mkdir(OUT, { recursive: true });
  const apps = (await get(`/v1/apps?filter[bundleId]=${encodeURIComponent(BUNDLE_ID)}&fields[apps]=bundleId`)).data;
  const app = apps.find((a) => a.attributes?.bundleId === BUNDLE_ID) || apps[0];
  if (!app) throw new Error(`No app with bundle id ${BUNDLE_ID} is visible to this API key.`);

  let failed = false;
  const step = async (label, fn) => {
    try { return await fn(); } catch (e) { failed = true; console.error(`${label}: ${e.message}`); return null; }
  };
  const c = await step('Crash reports', () => fetchCrashes(app.id));
  const s = await step('Screenshot feedback', () => fetchScreenshots(app.id));
  const b = await step('Xcode Cloud builds', () => fetchBuilds(app.id));
  if (b) await writeFile(join(OUT, 'builds.md'), '# Xcode Cloud builds\n\nNewest first.\n\n' + b.text);
  await writeIndex();

  console.log(`Crash reports: ${c ? `${c.total} (${c.added} new)` : 'failed'}`);
  console.log(`Screenshot feedback: ${s ? `${s.total} (${s.added} new)` : 'failed'}`);
  console.log(`Xcode Cloud builds: ${b ? b.count : 'failed'}`);
  if (failed) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
