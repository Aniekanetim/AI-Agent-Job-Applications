import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { digest, validate } from './image.mjs';

const run = (dir, args, input) => execFileSync('git', ['-C',dir,'-c','core.hooksPath='+ (process.platform==='win32'?'NUL':'/dev/null'),...args],
  {input,stdio:['pipe','pipe','pipe'], windowsHide:true,encoding:'utf8',maxBuffer:32*1024*1024});

function prepareGit(dir, files, root, portable) {
  run(dir,['init','--quiet','-b','main']);
  const names = files.filter(f=>f.source).map(f=>f.name);
  if (portable) {
    // A recovered installation never inherits the mirror's remote or its private history.
    fs.appendFileSync(path.join(dir,'.git/info/exclude'),'\n# Recovery workspace: opt in to tracking new files\n/*\n');
    run(dir,['--literal-pathspecs','add','-f','--pathspec-from-file=-','--pathspec-file-nul'],names.join('\0')+'\0');
    run(dir,['-c','user.name=Workspace Recovery','-c','user.email=recovery@localhost','commit','--no-gpg-sign','-qm','Recovered source']);
  } else {
  const head = run(root,['rev-parse','HEAD']).trim();
  if (run(root,['status','--porcelain','--untracked-files=no'])) throw Error('Use a clean trusted checkout for recovery.');
  run(dir,['fetch','--quiet','--no-tags','--',root,head]);
  run(dir,['reset','--quiet','--mixed',head]);
  if (run(dir,['status','--porcelain','--untracked-files=no'])) throw Error('Recovered source differs from trusted Git history.');
  }
  const indexed = run(dir,['ls-files','-z']).split('\0').filter(Boolean);
  const expected = new Set(names);
  if (indexed.length !== names.length || indexed.some(n=>!expected.has(n))) throw Error('Unexpected Git staging contents.');
  const privateNames = files.filter(f=>!f.source).map(f=>f.name).concat('.local/recovery-required.json','.local/backup/config.json');
  const ignored = new Set(run(dir,['check-ignore','--no-index','-z','--stdin'],privateNames.join('\0')+'\0').split('\0'));
  if (privateNames.some(n=>!ignored.has(n))) throw Error('Restore refused. Private files would be visible to Git.');
}

export function restore(root, image, destination, origin = null, standalone = false) {
  const {manifest,blobs} = validate(image);
  if (!destination) throw Error('Choose a new workspace directory with --to.');
  const target = path.resolve(destination);
  if (fs.existsSync(target) || !fs.existsSync(path.dirname(target))) throw Error('Choose an unused directory under an existing parent.');
  const parent = fs.realpathSync(path.dirname(target));
  const rel = path.relative(fs.realpathSync(root),parent);
  if (!(rel === '..' || rel.startsWith('..'+path.sep) || path.isAbsolute(rel))) throw Error('Choose a location outside the current workspace.');
  const stage = fs.mkdtempSync(path.join(parent,'.job-restore-'));
  try {
    const portable=standalone && manifest.format==='job-workspace-v2';
    let trusted = true;
    const tracked = portable ? new Set() : new Set(run(root,['ls-files','-z']).split('\0').filter(Boolean));
    for (const entry of manifest.entries) {
      const file = path.join(stage,entry.name);
      if (!portable && entry.source && (!tracked.delete(entry.name) || !fs.existsSync(path.join(root,entry.name)) ||
          digest(fs.readFileSync(path.join(root,entry.name))) !== entry.sha256)) trusted = false;
      fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
      fs.writeFileSync(file,blobs.get(entry.sha256),{flag:'wx',mode:0o600});
      if (digest(fs.readFileSync(file)) !== entry.sha256) throw Error('Restore verification failed.');
    }
    trusted &&= tracked.size === 0;
    fs.mkdirSync(path.join(stage,'.local'),{recursive:true,mode:0o700});
    const state = {revision:manifest.revision, snapshot:digest(JSON.stringify(manifest)), origin,
      trusted, restoredAt:new Date().toISOString()};
    fs.writeFileSync(path.join(stage,'.local/recovery-required.json'),JSON.stringify(state),{flag:'wx',mode:0o600});
    if (trusted) prepareGit(stage,manifest.entries,root,portable);
    else throw Error('Use a trusted checkout matching the backed-up source revision '+manifest.revision+' before restoring. No code executed.');
    const config=path.join(stage,'.local/backup/config.json');
    if (fs.existsSync(config)) {
      const saved=JSON.parse(fs.readFileSync(config,'utf8'));
      const same=origin && origin.repo===saved.repo && origin.id===saved.id;
      fs.writeFileSync(config,JSON.stringify({schemaVersion:2,repo:saved.repo,id:saved.id,
        enabled:false,previouslyEnabled:saved.enabled,commit:same?origin.commit:null,
        manifest:state.snapshot,verifiedAt:null}));
    }
    if (fs.existsSync(target)) throw Error('Destination appeared during recovery.');
    fs.renameSync(stage,target);
    return {target, files:manifest.entries.length, revision:manifest.revision, recoveryRequired:true};
  } catch (err) { fs.rmSync(stage,{force:true,recursive:true}); throw err; }
}

export function rebuild(target) {
  // Run the installed package manager without any package lifecycle scripts.
  const npm = process.env.npm_execpath;
  if (!npm || !path.isAbsolute(npm)) throw Error('Run through npm run backup to rebuild dependencies.');
  execFileSync(process.execPath,[npm,'ci','--ignore-scripts','--no-audit','--no-fund'],{cwd:target,windowsHide:true,timeout:240000,stdio:'pipe'});
  execFileSync(process.execPath,[npm,'run','--ignore-scripts','build'],{cwd:target,windowsHide:true,timeout:180000,stdio:'pipe'});
}
