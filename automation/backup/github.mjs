import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { digest, validate } from './image.mjs';

const branch = 'refs/heads/workspace-backup';
const oid = /^[a-f0-9]{40}$/;
function run(command, args, cwd, input) {
  const env = {...process.env, GIT_TERMINAL_PROMPT:'0', GH_PROMPT_DISABLED:'1', GH_HOST:'github.com',
    GIT_CONFIG_GLOBAL:path.join(cwd,"disabled-git-config"), GIT_CONFIG_NOSYSTEM:'1', GIT_ATTR_NOSYSTEM:'1'};
  for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|CONFIG_COUNT|CONFIG_PARAMETERS|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|TRACE.*)$/i.test(k)) delete env[k];
  try {
    return execFileSync(command,args,{cwd,env,input,windowsHide:true,timeout:180000,
      maxBuffer:300*1024*1024,stdio:['pipe','pipe','pipe']});
  } catch { throw Error(command + ' operation failed. Check authentication, connection, permissions and remote history.'); }
}

export function repositoryName(repo) {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(repo) || repo.endsWith('.git'))
    throw Error('Use a dedicated GitHub OWNER/REPOSITORY.');
  return repo;
}

export function github(repo, create = false) {
  repositoryName(repo);
  if (create) run('gh',['repo','create',repo,'--private'],os.tmpdir());
  return {
    url:'https://github.com/' + repo + '.git',
    check(write) {
      const result = JSON.parse(run('gh',['api','--hostname','github.com','repos/'+repo],os.tmpdir()));
      if (result.private !== true || result.visibility !== 'private' || result.fork || result.archived ||
          result.full_name.toLowerCase() !== repo.toLowerCase() || !result.id ||
          (write && !result.permissions?.push)) throw Error('A dedicated private, accessible non-fork repository is required.');
      return String(result.id);
    }
  };
}

// The application checkout is never used as the backup Git repository.
export function withRemote(remote, expectedId, operation) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'job-recovery-'));
  try {
    const id = remote.check(false);
    if (!id || expectedId && id !== expectedId) throw Error('Repository identity changed.');
    const git = (args, input) => run('git',['-c','credential.helper=','-c','credential.helper=!gh auth git-credential',
      '-c','http.followRedirects=false','-c','core.hooksPath='+os.devNull,...args],dir,input);
    git(['init','--bare','--quiet','--initial-branch=workspace-backup']);
    function guard(write=false) {
      if (remote.check(write) !== id) throw Error('Repository identity changed.');
    }
    function tip() {
      guard();
      const refs = git(['ls-remote','--refs',remote.url]).toString().trim();
      if (!refs) return null;
      const line = refs.split('\n').find(r=>r.endsWith('\t'+branch));
      if (refs.includes('\n') || !line || !oid.test(line.split('\t')[0])) throw Error('Choose an empty repository or a compatible backup.');
      return line.split('\t')[0];
    }
    function fetch(head, depth=1) {
      guard();
      git(['fetch','--no-tags','--quiet','--depth='+depth,remote.url,branch]);
      if (git(['rev-parse','FETCH_HEAD']).toString().trim() !== head) throw Error('Remote changed during transfer.');
    }
    const read = commit => readSnapshot(git,commit);
    function download(commit) {
      const head = tip();
      if (!head) throw Error('No backup exists yet.');
      if (commit && !oid.test(commit)) throw Error('Use the full snapshot commit ID.');
      fetch(head,commit && commit !== head ? 2147483647 : 1);
      if (commit && commit !== head) git(['merge-base','--is-ancestor',commit,head]);
      return {commit:commit || head, image:read(commit || head)};
    }
    function history() {
      const head = tip();
      if (!head) return [];
      fetch(head,2147483647);
      return git(['log','--format=%H %cI',head]).toString().trim().split('\n');
    }
    function publish(image, previous, retryInitial=false) {
      validate(image);
      const before = tip();
      const manifest = Buffer.from(JSON.stringify(image.manifest));
      if (before) {
        fetch(before);
        const old = git(['show',before+':manifest.json']);
        if (old.equals(manifest) && (before === previous || retryInitial && !previous && !/^parent /m.test(git(["cat-file","-p",before]).toString()) ||
          previous && git(['cat-file','-p',before]).toString().split('\n').includes('parent '+previous))) {
          read(before);
          return before;
        }
      }
      if (before !== previous) throw Error('Remote history differs. Restore or reconcile the other device before publishing.');
      const chunks = [];
      const line = text => chunks.push(Buffer.from(text+'\n'));
      const file = (name, bytes) => {
        line('M 100644 inline '+name);
        line('data '+bytes.length);
        chunks.push(bytes);
        line('');
      };
      line('commit '+branch);
      line('committer Workspace Backup <backup@localhost> '+Math.floor(Date.now()/1000)+' +0000');
      line('data 8');
      line('Snapshot');
      if (before) line('from '+before);
      line('deleteall');
      file('manifest.json',manifest);
      if (image.manifest.format==='job-workspace-v2') {
        file('.local/recovery-required.json', Buffer.from(JSON.stringify({backupMirror:true})));
        for (const e of image.manifest.entries) file(e.name,image.blobs.get(e.sha256));
      } else {
        for (const key of new Set(image.manifest.entries.map(e=>e.sha256))) file('files/'+key,image.blobs.get(key));
      }
      line(''); line('done');
      git(['fast-import','--quiet','--done'],Buffer.concat(chunks));
      const commit = git(['rev-parse',branch]).toString().trim();
      guard(true);
      git(['push','--quiet',remote.url,branch+':'+branch]);
      if (tip() !== commit) throw Error('Could not verify the published commit.');
      read(commit);
      return commit;
    }
    return operation({id,tip,history,download,publish});
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}

export function readSnapshot(git,commit) {
  if (!oid.test(commit)) throw Error('Invalid commit.');
  const manifest = JSON.parse(git(['show',commit+':manifest.json']).toString());
  if (!['job-workspace-v1','job-workspace-v2'].includes(manifest.format) || !Array.isArray(manifest.entries) || manifest.entries.length > 50000)
    throw Error('Unsupported backup repository.');
  const ids = [...new Set(manifest.entries.map(e=>e.sha256))];
  if (ids.some(key=>!/^[0-9a-f]{64}$/.test(key))) throw Error('Invalid object identifier.');
  const objects=new Map();
  if (manifest.format==='job-workspace-v2') {
    const paths=new Map();
    for (const row of git(['ls-tree','-rz',commit]).toString().split('\0').filter(Boolean)) {
      const match=/^100644 blob ([0-9a-f]{40})\t(.+)$/u.exec(row);
      if (!match) throw Error('Unexpected file type in mirror.');
      paths.set(match[2],match[1]);
    }
    if (!paths.delete('manifest.json') || !paths.delete('.local/recovery-required.json'))
      throw Error('Missing mirror metadata.');
    for (const e of manifest.entries) {
      const sha=paths.get(e.name);
      if (!sha || objects.has(e.sha256) && objects.get(e.sha256)!==sha) throw Error('Missing or inconsistent mirror file.');
      objects.set(e.sha256,sha);
      paths.delete(e.name);
    }
    if (paths.size) throw Error('Unexpected files in mirror.');
  }
  const raw = git(['cat-file','--batch'],ids.map(key=>(objects.get(key) ?? commit+':files/'+key)+'\n').join(''));
  const blobs = new Map();
  let pos=0;
  for (const key of ids) {
    const end = raw.indexOf(10,pos);
    const header = /^([a-f0-9]{40}) blob (\d+)$/.exec(raw.toString('ascii',pos,end));
    if (!header || end < pos) throw Error('Missing backup object.');
    pos=end+1;
    const bytes = raw.subarray(pos,pos+Number(header[2]));
    if (digest(bytes) !== key) throw Error('Corrupt backup object.');
    blobs.set(key,bytes);
    pos+=bytes.length+1;
  }
  return validate({manifest,blobs});
}
