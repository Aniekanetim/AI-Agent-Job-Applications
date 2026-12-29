import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { gzipSync, gunzipSync } from 'node:zlib';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const maxFile = 80 * 1024 * 1024, maxImage = 256 * 1024 * 1024;
const roots = ['Job Context', 'Site Architecture Context', 'Content Creation Context', 'Task Board', 'Application Workflow', 'Content Creation Workflow', 'automation'];
const stores = new Set(('agentmail-connection agentmail-intake application-limits attention-capability attention-health attention-preferences attention-session attention-state browser-in-app-scheduled browser-in-app browser-playwright-scheduled browser-preferences browser-readiness challenge-watches email-capabilities-scheduled email-capabilities email-connection email-host-connections email-onboarding email-provider-catalog inbox-state onboarding-pending-response onboarding-state operation-preferences settings-menu site-registry').split(' ').map(n => n + '.json'));
const records = new Set(['alerts','applications','task-controls','task-edits','publishing','attention-responses','challenge-observations','challenge-reports']);
const unsafe = /^(?:\.git|\.auth|\.env(?:\..*)?|node_modules|\.ssh|\.playwright.*|credentials?|cookies?|storage[-_]?state.*|.*\.pem|.*\.key|.*\.pfx|.*\.har)$/i;
const secret = /-----BEGIN (?:\w+ )?PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk_live_|am_live_)[A-Za-z0-9_-]{16,}|https?:\/\/[^\s/@"']+:[^\s/@"']+@|(?:^|[\s"'{,])(?:authorization|password|access[_-]?token|refresh[_-]?token|api[_-]?key|client[_-]?secret|cookie)["']?\s*[:=]\s*["']?(?:Bearer\s+)?[^\s"'<>{},]{6,}|[?&](?:access_token|api_key|x-amz-signature|x-goog-signature)=[^&\s]{6,}/i;

export function safeName(name) {
  if (typeof name !== 'string' || name.length > 1024 || name.normalize('NFC') !== name ||
      name.split('/').some(part => !part || /[. ]$|[\\<>:"|?*\x00-\x1f]|^(?:con|prn|aux|nul|com\d|lpt\d|git~\d)(?:\.|$)/i.test(part)
        || unsafe.test(part) && part !== '.env.example')) throw Error('Unsafe image path.');
  return name;
}

function allowed(name, source) {
  const [top, sub] = name.split('/');
  if (source && /\.(pdf|docx|zip|gz|sqlite|db)$/i.test(name)) return false;
  if (source) return ['.gitattributes','.gitignore','AGENTS.md','LICENSE','README.md','SETUP.md','package-lock.json','package.json','tsconfig.json','unified_project_context.md'].includes(name)
    || roots.includes(top) && !/\.local\./i.test(name) && (top !== 'Task Board' || name.endsWith('/.gitkeep') || name === 'Task Board/README.md');
  if (name === 'unified_project_context.local.md') return true;
  if (top === '.local') return (records.has(sub) && /\.(?:json|md|txt|pdf|docx|png|jpe?g|webp|mp4|mov|csv|html)$/i.test(name) && !/(?:^|\/)(?:cookies?|credentials?|storage[-_]?state|session[-_]?storage|network[-_]?traffic|raw[-_]?traffic|browser[-_]?profile|tokens?)(?:[./_-]|$)/i.test(name)) || stores.has(name.slice(7)) ||
    name === '.local/browser/visibility.json' || /^\.local\/(?:onboarding-|job-alert-instructions-)[\w.-]+\.md$/.test(name);
  if (top === 'Task Board') return /^Task Board\/(To Do|Email Alerts|Applied|Blocked|Cancelled|Deferred|Content Creation)\/[^/]+\.md$/.test(name);
  return roots.includes(top) && (/\.local\.(md|json|ts)$/.test(name) ||
    /^Job Context\/Candidate\/Role Profiles\/[^/]+\/Documents\/.+\.(pdf|docx|txt|md)$/i.test(name));
}

function scan(name, bytes, source) {
  if (bytes.length > maxFile) throw Error('File exceeds the 80 MiB backup limit.');
  if (/\bAKIA[A-Z0-9]{16}\b/.test(bytes.toString('utf8'))) throw Error('Possible access key.');
  if (source && !name.endsWith('.env.example')) {
    if (/-----BEGIN (?:\w+ )?PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk_live_|am_live_)[A-Za-z0-9_-]{16,}|https?:\/\/[^\s/@"']+:[^\s/@"']+@(?!example\.test\/)/i.test(bytes.toString('utf8')))
      throw Error('Possible embedded credential in project source.');
    return;
  }
  if (secret.test(bytes.toString('utf8')) || /(?:^|\/)(?:storage[-_]?state|cookies|credentials|session-storage)[^/]*\.json$/i.test(name))
    throw Error('Possible secret in an included file. Inspect locally before backup: ' + name);
}
function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding:'utf8', windowsHide:true, maxBuffer: 16*1024*1024 });
}

export function capture(root) {
  const source = new Set(git(root, 'ls-files', '-z').split('\0').filter(Boolean));
  const head = git(root, 'rev-parse', 'HEAD').trim();
  if (git(root,'status','--porcelain','--untracked-files=no')) throw Error('Commit or restore tracked source changes before backup so a trusted checkout can reproduce the image.');
  const blobs = new Map(), entries = [], seen = new Set();
  let total = 0;
  function add(name, referenced = false) {
    if (seen.has(name)) return;
    const tracked = source.has(name);
    if (!allowed(name, tracked) && !referenced) return;
    safeName(name);
    let file = root;
    for (const segment of name.split('/')) {
      file = path.join(file, segment);
      if (fs.lstatSync(file).isSymbolicLink()) throw Error('Linked files cannot be backed up.');
    }
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > maxFile || (total += st.size) > maxImage) throw Error('Unsupported file or image size.');
    const bytes = fs.readFileSync(file);
    scan(name, bytes, tracked);
    const sha256 = digest(bytes);
    entries.push({ name, source: tracked, sha256, size: bytes.length });
    blobs.set(sha256, bytes);
    seen.add(name);
  }
  for (const name of source) {
    if (!allowed(name,true)) throw Error("Unsupported tracked source. Review the backup allowlist before continuing.");
    add(name);
  }
  function walk(dir) {
    if (!fs.existsSync(path.join(root,dir))) return;
    if (fs.lstatSync(path.join(root,dir)).isSymbolicLink()) throw Error('Linked storage requires separate migration.');
    for (const item of fs.readdirSync(path.join(root,dir), { withFileTypes:true })) {
      const name = dir + '/' + item.name;
      if (unsafe.test(item.name) || dir === '.local' && item.isDirectory() && !records.has(item.name) && item.name !== 'browser') continue;
      if (item.isSymbolicLink()) throw Error('Linked private files cannot be backed up.');
      if (item.isDirectory()) walk(name);
      else add(name);
    }
  }
  for (const dir of [...roots,'.local']) walk(dir);
  for (const name of fs.readdirSync(root)) if (name.endsWith('.local.md')) add(name);
  // Only follow local references recorded by canonical state, never paths in email bodies.
  for (const entry of entries) {
    if (!entry.name.startsWith('.local/') || !stores.has(entry.name.slice(7))) continue;
    const data = JSON.parse(blobs.get(entry.sha256).toString().replace(/^\uFEFF/, ''));
    JSON.stringify(data, (key, value) => {
      if (typeof value === 'string' && /^(path|.*Reference|.*Evidence)$/i.test(key) && extra(value) &&
          fs.existsSync(path.join(root, safeName(value)))) add(value, true);
      return value;
    });
  }
  entries.sort((a,b) => a.name < b.name ? -1 : 1);
  const manifest = { format:'job-workspace-v1', revision:head, entries };
  if (entries.some(e=>!e.source)) {
    const names=entries.filter(e=>!e.source).map(e=>e.name);
    const ignored=execFileSync("git",["-C",root,"check-ignore","--no-index","-z","--stdin"],{input:names.join("\0")+"\0",encoding:"utf8",windowsHide:true,maxBuffer:16*1024*1024});
    if (ignored.split("\0").length!==names.length+1) throw Error("Private files must be Git-ignored before backup.");
  }
  return validate({ manifest, blobs });
}

function extra(name) {
  return /^\.local\/[a-z0-9_-][\w. -]*\.(json|md|txt|pdf|docx)$/i.test(name) &&
    !/(?:recovery-|session|credential|auth[-_]|token|cookie|snapshot|backup|secret|storage[-_]?state|\.env)/i.test(name);
}
export function validate(image) {
  const { manifest:m, blobs } = image;
  if (m.format !== 'job-workspace-v1' || !/^[a-f0-9]{40,64}$/.test(m.revision) || !Array.isArray(m.entries) || m.entries.length > 50000)
    throw Error('Unsupported or corrupt recovery image.');
  const names = new Set();
  let total = 0;
  for (const e of m.entries) {
    const key = safeName(e.name).toLowerCase(), bytes = blobs.get(e.sha256);
    if (!/^[a-f0-9]{64}$/.test(e.sha256) || names.has(key) || typeof e.source !== 'boolean' || !(allowed(e.name,e.source) || !e.source && extra(e.name)) ||
        !bytes || bytes.length !== e.size || digest(bytes) !== e.sha256 || (total += bytes.length) > maxImage)
      throw Error('Invalid image entry, size, collision or checksum.');
    scan(e.name, bytes, e.source);
    names.add(key);
  }
  for (const required of ['.gitignore','package.json','package-lock.json','AGENTS.md'])
    if (!m.entries.some(e=>e.source && e.name === required)) throw Error('Missing required project source.');
  if (new Set(m.entries.map(e=>e.sha256)).size !== blobs.size) throw Error("Unreferenced backup object.");
  return image;
}

export function pack(image) {
  const { manifest, blobs } = validate(image);
  const buffer = Buffer.from(JSON.stringify({manifest, blobs:Object.fromEntries([...blobs].map(([id,b])=>[id,b.toString('base64')]))}));
  return gzipSync(buffer);
}
export function unpack(bytes) {
  const raw = JSON.parse(gunzipSync(bytes, {maxOutputLength:400*1024*1024}));
  return validate({manifest:raw.manifest, blobs:new Map(Object.entries(raw.blobs).map(([id,b])=>[id,Buffer.from(b,'base64')]))});
}
