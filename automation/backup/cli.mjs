import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { github, withRemote, repositoryName, readSnapshot } from './github.mjs';
import { digest, pack, unpack } from './image.mjs';
import { restore, rebuild } from './restore.mjs';
import { config, connect, consistent, running, sync, setting, watch, recovery } from './service.mjs';

const script = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(script),'../..');
const [action='help',...args] = process.argv.slice(2);
function opt(key) {
  const index = args.indexOf('--'+key);
  return index < 0 ? undefined : args[index+1];
}
function print(value) { console.log(JSON.stringify(value,null,2)); }
function start() {
  if (!config(root)?.enabled || recovery(root) || running(root)) return;
  const child = spawn(process.execPath,[script,'watch'],{cwd:root,detached:true,stdio:'ignore',windowsHide:true});
  child.unref();
}
function summary(image) {
  const entries = image.manifest.entries;
  return {revision:image.manifest.revision, files:entries.length, bytes:entries.reduce((n,e)=>n+e.size,0),
    privateFiles:entries.filter(e=>!e.source).length, tickets:entries.filter(e=>!e.source && e.name.startsWith('Task Board/')).length,
    fingerprint:digest(JSON.stringify(image.manifest))};
}

function install(image,origin,portable) {
  const result=restore(root,image,opt('to'),origin,portable);
  print(result);
  if (!args.includes('--offline')) {
    try { rebuild(result.target); print({dependencies:'rebuilt'}); }
    catch { throw Error('Files restored. Retry npm ci --ignore-scripts and npm run build in the new workspace.'); }
  }
}

function finish() {
  const file = path.join(root,'.local/recovery-required.json');
  const state = JSON.parse(fs.readFileSync(file,'utf8'));
  if (state.backupMirror) throw Error('Run recover into a new directory first.');
  const name = opt('evidence');
  if (!/^\.local\/[A-Za-z0-9_-]+\.json$/.test(name??'')) throw Error('Supply the new machine verification report.');
  if (fs.lstatSync(path.join(root,name)).isSymbolicLink()) throw Error("Use a local verification report.");
  const report = JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
  if (report.snapshot !== state.snapshot || !(Date.parse(report.checkedAt) >= Date.parse(state.restoredAt)) ||
      Date.parse(report.checkedAt)>Date.now()) throw Error('Use fresh verification for this restored image.');
  for (const key of ['previousWorkerStopped','sourceVerified','documentsVerified','runtimeVerified','accessRevalidated','uncertainActionsReconciled']) {
    const ref=report[key];
    if (!/^\.local\/[A-Za-z0-9_-]+\.(?:md|json)$/.test(ref?.path??'') ||
        ref.path === ".local/recovery-required.json" || fs.lstatSync(path.join(root,ref.path)).isSymbolicLink() ||
        !fs.statSync(path.join(root,ref.path)).size || digest(fs.readFileSync(path.join(root,ref.path)))!==ref.sha256) throw Error('Missing verified evidence for '+key);
  }
  fs.renameSync(file,path.join(root,'.local/recovery-complete.json'));
  print({recovery:'verified',next:'Revalidate recurring capabilities before enabling any schedule. Reconnect backups on this device.'});
}

try {
  if (action==='recover') {
    const expected=opt('commit');
    const git=(args,input)=>execFileSync('git',args,{cwd:root,input,windowsHide:true,maxBuffer:300*1024*1024});
    if (!/^[a-f0-9]{40}$/.test(expected??'') || git(['rev-parse','HEAD']).toString().trim()!==expected)
      throw Error('Supply the verified private backup commit with --commit.');
    const image=readSnapshot(git,expected);
    if (image.manifest.format!=='job-workspace-v2') throw Error('This snapshot predates standalone recovery.');
    const entry=image.manifest.entries.find(e=>e.name==='.local/backup/config.json');
    const binding=entry && JSON.parse(image.blobs.get(entry.sha256));
    const origin=binding ? {repo:repositoryName(binding.repo),id:binding.id,commit:expected} : null;
    print(summary(image));
    if (!args.includes('--preview')) install(image,origin,true);
  } else if (action==='ensure') {
    if (fs.existsSync(path.join(root,'.local/backup/config.json'))) start();
  } else if (action==='watch') await watch(root);
  else if (action==='preview') print(summary(consistent(root)));
  else if (action==='connect') {
    const repo = repositoryName(opt('repo')??'');
    if (!args.includes('--accept-readable')) throw Error('Repository readers can see private data and history. Confirm the destination and use --accept-readable.');
    try { print(connect(root,repo,github(repo,args.includes("--create")))); } finally { start(); }
  } else if (action==='status') {
    const c=config(root);
    const status = {...(c??{enabled:false}),watcher:running(root),recoveryRequired:recovery(root)};
    if (c?.repo) {
      try { status.pending = summary(consistent(root)).fingerprint !== c.manifest; }
      catch { status.pending = 'unknown'; }
    }
    print(status);
  } else if (action==='sync') print(sync(root));
  else if (['pause','disconnect','resume'].includes(action)) {
    const result=setting(root,action);
    if (action==='resume') { try { print(sync(root)); } finally { start(); } }
    else print(result);
  } else if (action==='finish') finish();
  else if (['history','verify','download','restore'].includes(action)) {
    const c = config(root);
    const repo = opt('repo') ?? c?.repo;
    let origin = null;
    const file = opt('file');
    if (action==='restore' && file && (opt('repo') || opt('commit'))) throw Error('Choose one restore source.');
    const image = action==='restore' && file ? unpack(fs.readFileSync(file)) :
      withRemote(github(repo??''),repo===c?.repo ? c.id : null,client=>{
        if (action==='history') { print(client.history()); return; }
        const result = client.download(opt('commit'));
        origin = {repo,id:client.id,commit:result.commit};
        return result.image;
      });
    if (action==='verify') {
      const info=summary(image);
      if (!opt('commit') && c?.repo===repo && (origin.commit!==c.commit || info.fingerprint!==c.manifest))
        throw Error('Latest snapshot differs from the last acknowledged local backup.');
      print({origin,...info});
    } else if (action==='download') {
      if (!opt('out')) throw Error('Specify --out outside this workspace.');
      const out=path.resolve(opt('out'));
      const rel=path.relative(root,fs.realpathSync(path.dirname(out)));
      if (!(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))) throw Error('Save the private archive outside the checkout.');
      const bytes=pack(image);
      fs.writeFileSync(out,bytes,{mode:0o600,flag:'wx',flush:true});
      print({origin,archiveSha256:digest(bytes),...summary(unpack(fs.readFileSync(out)))});
    } else if (action==='restore') {
      print({origin,...summary(image)});
      if (!args.includes('--preview')) {
        const verifiedFile=file && opt('sha256')===digest(fs.readFileSync(file));
        install(image,origin,!!verifiedFile || !!origin && !!opt('commit'));
      }
    }
  } else if (action==='help') console.log('Backup & Recovery: recover --commit VERIFIED_SHA --to NEW_DIR | preview | connect --repo OWNER/REPO [--create] --accept-readable | status | sync | pause | resume | disconnect | history | verify | download --out FILE | restore (--repo OWNER/REPO [--commit SHA] | --file FILE) (--preview | --to NEW_DIR [--offline]) | finish --evidence .local/report.json');
  else throw Error('Unknown backup command.');
} catch(e) {
  console.error(e.code || e instanceof SyntaxError ? 'Backup operation failed. Inspect local configuration and file access.' : e.message);
  if (action!=='ensure') process.exitCode=1;
}
