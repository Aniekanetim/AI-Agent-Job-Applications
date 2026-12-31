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
  if (/\bBearer\s+[A-Za-z0-9_.-]{24,}|(?:password|access[_-]?token|refresh[_-]?token|api[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i.test(bytes.toString('utf8')) &&
      !/^(?:\.local\/build\/)?automation\/tests\//.test(name))
    throw Error('Possible embedded secret. Review locally: '+name);
  if (source && !name.endsWith('.env.example')) {
    if (/-----BEGIN (?:\w+ )?PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk_live_|am_live_)[A-Za-z0-9_-]{16,}|https?:\/\/[^\s/@"']+:[^\s/@"']+@(?!example\.test\/)/i.test(bytes.toString('utf8')))
      throw Error('Possible embedded credential in project source.');
    return;
  }
  if (secret.test(bytes.toString('utf8').replace(/\bwork authorization:/gi,'work eligibility:')) || /(?:^|\/)(?:storage[-_]?state|cookies|credentials|session-storage)[^/]*\.json$/i.test(name))
    throw Error('Possible secret in an included file. Inspect locally before backup: ' + name);
}
function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding:'utf8', windowsHide:true, maxBuffer: 16*1024*1024 });
}

// V2 captures the tree by default. V1's allowlist is only for decoding old images.
export function excluded(name) {
  if (name === '.local/backup/config.json' || /^(?:\.local\/build\/)?automation\/attention\/session-state\.(?:ts|js)$/.test(name)) return false;
  if (/(?:^|\/)(?:\.env(?:\.(?!example$).*)?|\.yarnrc(?:\.yml)?|\.pypirc|\.git-credentials|\.docker|\.kube|\.azure|\.config\/gh|\.local\/backup\/.*)$/i.test(name)) return true;
  if (/^\.local\/pr\d+-(?:extra\.txt|.*tests\.log|settings\.log)$/.test(name)) return true;
  return name.split('/').some(p => (unsafe.test(p) && p !== '.env.example') ||
    /^(?:\.npmrc|\.netrc|\.aws|\.gnupg|\.cache|\.hg|\.svn|\.github|__pycache__|\.DS_Store|.*\.(?:har|p12|kdbx|job-backup\.gz|tmp|tsbuildinfo)|id_(?:rsa|ed25519)|(?:credentials?|cookies?|passwords?|secrets?|tokens?|sessions?|session-storage|browser-profile|raw-traffic|network-traffic)(?:[._-].*)?)$/i.test(p)) ||
    /^(?:output\/playwright|\.local\/(?:ownership|backup|browsers|check|pr\d+(?:-final|-rehearsal)?|cv-review-tests|role-tests))(?:\/|$)/i.test(name) ||
    /^\.local\/(?:recovery-(?:required|complete)\.json|browser\/effective-[a-f0-9]+\.json)$/i.test(name) ||
    /(?:^|\/)(?:.*[-_.])?(?:auth-state|storage[-_]?state|cookies|credentials|private-key|access-token|refresh-token)(?:\.|$)/i.test(name);
}

export function capture(root) {
  const source = new Set(git(root,'ls-files','-z').split('\0').filter(Boolean));
  const head = git(root,'rev-parse','HEAD').trim();
  const entries=[], blobs=new Map();
  let total=0;
  function add(name,bytes) {
    if (bytes.length > maxFile || (total+=bytes.length)>maxImage) throw Error('Unsupported file or image size.');
    const sha256=digest(bytes);
    entries.push({name,source:source.has(name),sha256,size:bytes.length});
    blobs.set(sha256,bytes);
  }
  function walk(dir) {
    for (const item of fs.readdirSync(path.join(root,dir),{withFileTypes:true})) {
      const name=dir ? dir+'/'+item.name : item.name;
      if (excluded(name)) continue;
      safeName(name);
      const file=path.join(root,name);
      if (item.isSymbolicLink()) throw Error('Linked files require separate migration: '+name);
      if (item.isDirectory()) {
        if (fs.existsSync(path.join(file,'.git'))) throw Error('Review nested checkout: '+name);
        walk(name);
      } else {
        if (!item.isFile() || fs.statSync(file).size>maxFile) throw Error('Unsupported file: '+name);
        add(name,fs.readFileSync(file));
      }
    }
  }
  walk('');
  const captured=new Set(entries.map(e=>e.name));
  for (const name of source) {
    if (!captured.has(name) && fs.existsSync(path.join(root,name)))
      throw Error('A tracked file was omitted. Review the backup exclusions: '+name);
  }
  // Keep the destination and preference without locks, errors or a self-referential commit ID.
  const config=path.join(root,'.local/backup/config.json');
  if (fs.existsSync(config)) {
    for (const p of [path.dirname(config),config]) if (fs.lstatSync(p).isSymbolicLink()) throw Error('Linked backup config.');
    const {repo,id,enabled}=JSON.parse(fs.readFileSync(config));
    if (repo) add('.local/backup/config.json',Buffer.from(JSON.stringify({schemaVersion:2,repo,id,enabled:!!enabled})));
  }
  entries.sort((a,b)=>a.name<b.name?-1:1);
  return validate({manifest:{format:'job-workspace-v2',revision:head,entries},blobs});
}

function extra(name) {
  return /^\.local\/[a-z0-9_-][\w. -]*\.(json|md|txt|pdf|docx)$/i.test(name) &&
    !/(?:recovery-|session|credential|auth[-_]|token|cookie|snapshot|backup|secret|storage[-_]?state|\.env)/i.test(name);
}
export function validate(image) {
  const { manifest:m, blobs } = image;
  if (!['job-workspace-v1','job-workspace-v2'].includes(m.format) || !/^[a-f0-9]{40,64}$/.test(m.revision) || !Array.isArray(m.entries) || m.entries.length > 50000)
    throw Error('Unsupported or corrupt recovery image.');
  const names = new Set();
  let total = 0;
  for (const e of m.entries) {
    const key = safeName(e.name).toLowerCase(), bytes = blobs.get(e.sha256);
    if (!/^[a-f0-9]{64}$/.test(e.sha256) || names.has(key) || typeof e.source !== 'boolean' || (m.format==='job-workspace-v2' ? excluded(e.name) || key==='manifest.json' || key.startsWith('manifest.json/') : !(allowed(e.name,e.source) || !e.source && extra(e.name))) ||
        !bytes || bytes.length !== e.size || digest(bytes) !== e.sha256 || (total += bytes.length) > maxImage)
      throw Error('Invalid image entry, size, collision or checksum.');
    scan(e.name, bytes, e.source || e.name.startsWith('.local/build/') || /\.[cm]?js$/.test(e.name));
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
