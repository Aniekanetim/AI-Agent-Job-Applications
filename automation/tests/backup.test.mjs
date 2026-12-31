import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {capture,pack,unpack,validate} from '../backup/image.mjs';
import {connect,sync,setting,consistent} from '../backup/service.mjs';
import {repositoryName,withRemote} from '../backup/github.mjs';
import {restore} from '../backup/restore.mjs';

function fixture(t) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'backup-test-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const root=path.join(base,'source'), target=path.join(base,'new');
  const remote={url:path.join(base,'server.git'),check:()=> '42'};
  const git=(...args)=>execFileSync('git',args,{cwd:base,windowsHide:true,stdio:'pipe'}).toString();
  const put=(name,data='{}')=>{
    const file=path.join(root,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,data);
  };
  git('init','--bare',remote.url);
  git('init',root);
  for(const name of ['AGENTS.md','package.json','package-lock.json']) put(name);
  put('.gitignore','.local/\n*.local.md\nTask Board/\nDocuments/\n.env\n.auth/\n');
  git('-C',root,'add','.');
  git('-C',root,'-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','test');
  put('Job Context/Candidate/Role Profiles/QA/Documents/cv.pdf',Buffer.from([0,255,2]));
  put('Task Board/To Do/task.md','prepared');
  put('.local/onboarding-state.json');
  put('.env','password=example-value');
  put('.auth/cookies.json');
  put('.local/browser/session.json');
  return {root,target,put,remote,git};
}

test('incremental snapshots, history, older download, pause and stale writer',t=>{
  const {root,remote,put}=fixture(t);
  const first=connect(root,'example/private',remote);
  assert.equal(sync(root,remote).commit,first.commit);
  setting(root,'pause');
  assert.throws(()=>sync(root,remote),/paused/);
  setting(root,'resume');
  put('Task Board/To Do/task.md','attempted');
  put('new folder/日本 settings.json','new');
  put('.local/new-service/preferences.json','{}');
  put('.local/build/app.js','// build');
  const second=sync(root,remote);
  assert.notEqual(first.commit,second.commit);
  withRemote(remote,'42',client=>{
    assert.equal(client.history().length,2);
    const current=client.download().image;
    assert.ok(current.manifest.entries.some(e=>e.name==='new folder/日本 settings.json'));
    assert.ok(current.manifest.entries.some(e=>e.name==='.local/new-service/preferences.json'));
    assert.ok(current.manifest.entries.some(e=>e.name==='.local/build/app.js'));
    assert.equal(current.manifest.format,'job-workspace-v2');
    const previous=client.download(first.commit).image;
    assert.equal(previous.blobs.get(previous.manifest.entries.find(e=>e.name.endsWith('task.md')).sha256).toString(),'prepared');
    assert.throws(()=>client.publish(previous,first.commit),/history/);
  });
  assert.throws(()=>sync(root,{...remote,check:()=> '43'}),/identity/);
  setting(root,'disconnect');
  assert.throws(()=>sync(root,remote),/paused/);
});

test('portable restore preserves bytes, excludes sessions and gates live work',t=>{
  const {root,target,git,remote}=fixture(t);
  fs.writeFileSync(path.join(root,'.local/application-limits.json'),'{"attempts":1}');
  const image=unpack(pack(capture(root)));
  assert.equal(image.manifest.entries.length,8);
  restore(root,image,target);
  assert.equal(git('-C',target,'status','--porcelain'),'');
  assert.equal(git('-C',target,'rev-parse','HEAD'),git('-C',root,'rev-parse','HEAD'));
  assert.equal(git('-C',target,'remote'),'');
  assert.equal(fs.readFileSync(path.join(target,'.local/application-limits.json'),'utf8'),'{"attempts":1}');
  assert.ok(fs.existsSync(path.join(target,'.local/recovery-required.json')));
  assert.deepEqual(fs.readFileSync(path.join(target,'Job Context/Candidate/Role Profiles/QA/Documents/cv.pdf')),Buffer.from([0,255,2]));
  assert.throws(()=>connect(target,'example/private',remote),/recovery/);
  assert.throws(()=>restore(root,image,target),/unused/);
});

test('reject corrupt, unsafe, untrusted and busy snapshots',t=>{
  const {root,put,target}=fixture(t);
  assert.throws(()=>repositoryName('https://example.org/test'));
  const image=capture(root);
  const entry=image.manifest.entries[0];
  const original=entry.name;
  entry.name='../outside';
  assert.throws(()=>validate(image),/Unsafe/);
  entry.name=original;
  put('AGENTS.md','other source');
  assert.notEqual(capture(root).manifest.entries.find(e=>e.name==='AGENTS.md').sha256,image.manifest.entries.find(e=>e.name==='AGENTS.md').sha256);
  assert.throws(()=>restore(root,image,target),/trusted/);
  assert.ok(!fs.existsSync(target));
  put('AGENTS.md');
  image.blobs.set(entry.sha256,Buffer.from('bad'));
  assert.throws(()=>validate(image),/checksum/);
  put('Job Context/profile.local.md','password=example-value');
  assert.throws(()=>capture(root),/secret/);
  put('.local/ownership/work.json');
  assert.throws(()=>consistent(root),/busy/);
});

test('lost write access preserves prior commit and retry captures missed saves',t=>{
  const {root,remote,put}=fixture(t);
  const old=connect(root,'example/private',remote);
  put('.local/onboarding-state.json','{"paused":true}');
  put('.local/alerts/example/credentials.json','{"password":"hidden-value"}');
  put('.local/applications/example/raw-traffic.json');
  const denied={...remote,check(write){
    if(write) throw Error('visibility changed');
    return '42';
  }};
  assert.throws(()=>sync(root,denied),/visibility changed/);
  withRemote(remote,'42',client=>assert.equal(client.tip(),old.commit));
  const updated=sync(root,remote);
  assert.notEqual(updated.commit,old.commit);
  withRemote(remote,'42',client=>{
    const {image}=client.download();
    assert.equal(image.manifest.entries.length,8);
    assert.equal(image.manifest.entries.find(e=>e.name.endsWith('onboarding-state.json')).size,15);
  });
});

test('migrate v1 without rewriting it and recover after losing the source',t=>{
  const {root,target,remote,put,git}=fixture(t);
  const legacy=capture(root);
  legacy.manifest.format='job-workspace-v1';
  const first=withRemote(remote,null,c=>c.publish(legacy,null));
  put('.local/backup/config.json',JSON.stringify({repo:'example/private',id:'42',enabled:true,commit:first}));
  put('.local/browser/cli.config.json','{"headed":true}');
  put('.local/receipts/one.txt','pending');
  put('untracked preference.txt','private');
  const next=sync(root,remote);
  assert.equal(git('--git-dir',remote.url,'rev-parse',next.commit+'^').trim(),first);
  assert.equal(git('--git-dir',remote.url,'show',next.commit+':.local/receipts/one.txt'),'pending');
  assert.ok(JSON.parse(git('--git-dir',remote.url,'show',next.commit+':.local/recovery-required.json')).backupMirror);
  const image=withRemote(remote,'42',client=>{
    assert.equal(client.download(first).image.manifest.format,'job-workspace-v1');
    return client.download().image;
  });
  fs.renameSync(root,root+'-unavailable');
  restore(remote.url,image,target,{repo:next.repo,id:next.id,commit:next.commit},true);
  assert.equal(git('-C',target,'remote'),'');
  assert.equal(git('-C',target,'status','--porcelain'),'');
  assert.equal(git('-C',target,'ls-files').trim().split('\n').length,4);
  const c=JSON.parse(fs.readFileSync(path.join(target,'.local/backup/config.json')));
  assert.equal(c.enabled,false);
  assert.equal(c.commit,next.commit);
  assert.ok(fs.existsSync(path.join(target,'.local/browser/cli.config.json')));
  assert.equal(fs.readFileSync(path.join(target,'untracked preference.txt'),'utf8'),'private');
  assert.throws(()=>setting(target,'resume'),/recovery/);
});

test('deletions and renames are reflected without losing earlier data',t=>{
  const {root,remote,put}=fixture(t);
  put('old/settings.json','saved');
  put('temporary.txt','remove');
  const old=connect(root,'example/private',remote);
  fs.renameSync(path.join(root,'old'),path.join(root,'new'));
  fs.unlinkSync(path.join(root,'temporary.txt'));
  sync(root,remote);
  withRemote(remote,'42',client=>{
    const names=id=>client.download(id).image.manifest.entries.map(e=>e.name);
    const current=names();
    assert.ok(current.includes('new/settings.json'));
    assert.ok(!current.includes('old/settings.json') && !current.includes('temporary.txt'));
    assert.ok(names(old.commit).includes('temporary.txt'));
  });
});

test('session implementation travels, session data stays private and excluded tracked files fail closed',t=>{
  const {root,put,git}=fixture(t);
  put('automation/attention/session-state.ts','export const active = false;');
  put('.local/build/automation/attention/session-state.js','export const active = false;');
  git('-C',root,'add','automation/attention/session-state.ts');
  const names=capture(root).manifest.entries.map(e=>e.name);
  assert.ok(names.includes('automation/attention/session-state.ts'));
  assert.ok(names.includes('.local/build/automation/attention/session-state.js'));
  assert.ok(!names.includes('.local/browser/session.json'));
  put('missing/session.json');
  git('-C',root,'add','missing/session.json');
  assert.throws(()=>capture(root),/tracked file was omitted/);
});
