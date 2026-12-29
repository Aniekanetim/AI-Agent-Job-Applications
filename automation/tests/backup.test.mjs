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
  const second=sync(root,remote);
  assert.notEqual(first.commit,second.commit);
  withRemote(remote,'42',client=>{
    assert.equal(client.history().length,2);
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
  assert.throws(()=>capture(root),/tracked source/);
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
    assert.equal(image.manifest.entries.length,7);
    assert.equal(image.manifest.entries.find(e=>e.name.endsWith('onboarding-state.json')).size,15);
  });
});
