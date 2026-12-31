import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { capture, digest } from './image.mjs';
import { github, withRemote } from './github.mjs';

export function directory(root) {
  const dir = path.join(root,'.local','backup');
  for (const p of [path.dirname(dir),dir]) {
    if (!fs.existsSync(p)) fs.mkdirSync(p,{mode:0o700});
    if (fs.lstatSync(p).isSymbolicLink() || !fs.statSync(p).isDirectory()) throw Error('Unsafe private backup directory.');
  }
  return dir;
}
function read(root,name) {
  const file = path.join(directory(root),name);
  if (!fs.existsSync(file)) return null;
  if (fs.lstatSync(file).isSymbolicLink()) throw Error('Linked backup state.');
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
function write(root, name, data) {
  const dir = directory(root), tmp = path.join(dir,randomUUID()+'.tmp');
  fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx',flush:true});
  fs.renameSync(tmp,path.join(dir,name));
}
export const config = root => read(root,'config.json');
export const recovery = root => fs.existsSync(path.join(root,'.local/recovery-required.json'));

export function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid,0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}
export function exclusive(root, name, fn) {
  const file = path.join(directory(root),name+'.lock');
  const owner = read(root,name+'.lock');
  if (owner && alive(owner.pid)) throw Error('Backup operation already running.');
  if (owner) fs.unlinkSync(file);
  const id = randomUUID();
  fs.writeFileSync(file,JSON.stringify({id,pid:process.pid}),{flag:'wx',mode:0o600});
  const release = () => { if (read(root,name+'.lock')?.id === id) fs.unlinkSync(file); };
  try {
    const result = fn();
    if (result instanceof Promise) return result.finally(release);
    release(); return result;
  } catch(e) { release(); throw e; }
}

function idle(root) {
  const dir = path.join(root,'.local/ownership');
  if (fs.existsSync(dir) && fs.readdirSync(dir).some(n=>n.endsWith('.json') || n.endsWith('.recovery')))
    throw Error('Workspace busy. Retry when the current operation finishes.');
}

export function consistent(root) {
  idle(root);
  const first = JSON.stringify(capture(root).manifest);
  idle(root);
  const image = capture(root);
  idle(root);
  if (first !== JSON.stringify(image.manifest)) throw Error('Workspace changed during capture. Retrying on the next pass.');
  return image;
}

export function connect(root,repo,remote=github(repo)) {
  return exclusive(root,'sync',()=>{
    if (recovery(root)) throw Error('Finish workspace recovery first.');
    const current = config(root);
    const old = current?.previous ?? current;
    if (old?.enabled) throw Error('Pause the current connection before changing destinations.');
    return withRemote(remote,old?.repo===repo ? old.id : null, client=>{
      const head = client.tip();
      if (head && !(old?.repo===repo && old.commit===head)) {
        const restored = readRecoveryRecord(root);
        if (!restored || restored.origin?.id !== client.id || restored.origin?.commit !== head)
          throw Error('Existing history requires restore from the latest verified commit. Never overwrite another workspace.');
      }
      const c = {schemaVersion:2,repo,id:client.id,enabled:true,commit:head,manifest:null,verifiedAt:null};
      write(root,'config.json',c);
      return push(root,client,c,consistent(root));
    });
  });
}
function readRecoveryRecord(root) {
  const p = path.join(root,'.local/recovery-complete.json');
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p,'utf8')) : null;
}
function push(root,client,c,image) {
  const hash = digest(JSON.stringify(image.manifest));
  const commit = client.publish(image,c.commit,!c.commit && !c.manifest);
  const updated = {...c,schemaVersion:2,commit,manifest:hash,verifiedAt:new Date().toISOString(),error:null};
  write(root,'config.json',updated);
  return updated;
}
export function sync(root,remote) {
  return exclusive(root,'sync',()=>{
    const c = config(root);
    if (!c?.enabled || recovery(root)) throw Error('Backup paused or recovery pending.');
    try {
      const image = consistent(root);
      const changed = digest(JSON.stringify(image.manifest)) !== c.manifest;
      return withRemote(remote ?? github(c.repo),c.id,client=>{
        if (!changed) {
          if (client.tip() !== c.commit) throw Error('Remote history changed. Inspect the other device.');
          if (c.error) { c.error=null; write(root,'config.json',c); }
          return c;
        }
        return push(root,client,c,image);
      });
    } catch(e) {
      const message = e.code ? 'File or repository operation failed.' : e.message.slice(0,200);
      if (c.error !== message) write(root,'config.json',{...c,error:message});
      throw e;
    }
  });
}
export function setting(root,action) {
  return exclusive(root,'sync',()=>{
    if (recovery(root)) throw Error('Finish workspace recovery first.');
    const c=config(root);
    if (!c?.repo) throw Error('Connect a private repository first.');
    const next = action==='disconnect' ? {schemaVersion:1,enabled:false,repo:null,previous:{repo:c.repo,id:c.id,commit:c.commit}} : {...c,enabled:action==='resume'};
    write(root,'config.json',next);
    return next;
  });
}
export function running(root) { return alive(read(root,'watch.lock')?.pid); }

export async function watch(root) {
  await exclusive(root,'watch',async()=>{
    let dirty = true, last = 0, due = 0, retries = 0;
    const trigger = (event,name) => {
      const p = name?.replaceAll('\\','/') ?? '';
      if (/^(?:\.git|node_modules|output|\.local\/(?:backup|ownership|build|browsers|check|pr2))(?:\/|$)/.test(p)) return;
      dirty = true;
      if (/(?:inbox-state|task-controls|onboarding-state|Task Board)/.test(p)) due = Math.min(due,Date.now()+2000);
    };
    let watcher;
    try {
      watcher = fs.watch(root,{recursive:true},trigger);
      watcher.on('error',()=>{ watcher.close(); dirty=true; });
    } catch { /* Periodic reconciliation covers hosts without recursive watches. */ }
    try {
      while (config(root)?.enabled && !recovery(root)) {
        if ((dirty || Date.now()-last >= 300000) && Date.now() >= due) {
          dirty=false;
          try { sync(root); last=Date.now(); retries=0; due=last+15000; }
          catch { dirty=true; due=Date.now()+Math.min(300000,5000*2**Math.min(6,retries++)); }
        }
        await new Promise(resolve=>setTimeout(resolve,2000));
      }
    } finally { watcher?.close(); }
  });
}
