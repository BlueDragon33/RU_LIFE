// Real local workerd/D1 integration through the existing Wrangler dependency.
// No network service, remote D1, production data or live admin ticket is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require=createRequire(import.meta.url);
const { Miniflare }=createRequire(require.resolve('wrangler/package.json'))('miniflare');
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const transpile=(p,imports)=> {
 const result=ts.transpileModule(read(p),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
 let out=result.outputText;
 for(const [a,b] of imports)out=out.replaceAll(a,b);
 return out;
};
const worker=`
import {registerGuide,challengeGuide,authorizeGuide,readGuide,listGuide,controlGuide} from './guide-scope.server.mjs';
import {registerRuLifeDevice,createRuLifeChallenge,verifyRuLifeAccessToken} from './device-registry.server.mjs';
const actor={role:'owner',actor:'fixture-owner',controlDeviceId:'fixture-QT',ticketId:'fixture-ticket'};
export default {async fetch(request,env){
 try {
  const p=await request.json();let value;
  switch(p.action){
   case 'control':value=await controlGuide(env.DB,actor,p.command,p.now);break;
   case 'register':value=await registerGuide(env.DB,registerRuLifeDevice,p.key,p.profile??{},p.now);break;
   case 'challenge':value=await challengeGuide(env.DB,p.id,p.now);break;
   case 'authorize':value=await authorizeGuide(env.DB,p.id,p.challenge,p.signature,p.now);break;
   case 'read':value=await readGuide(env.DB,p.token,p.now);break;
   case 'list':value=await listGuide(env.DB,p.now);break;
   case 'legacy-register':value=await registerRuLifeDevice(p.key,{});break;
   case 'legacy-challenge':value=await createRuLifeChallenge(p.id);break;
   case 'legacy-token':value=await verifyRuLifeAccessToken(p.token);break;
   default:return Response.json({code:'INVALID_FIXTURE_ACTION'},{status:400});
  }
  return Response.json({value});
 } catch(e) {return Response.json({code:e.code??'RUNTIME_ERROR',message:String(e.message??e)},{status:e.status??500})}
}};
`;
const files=['0000_ru_life_device_gateway.sql','0001_control_command_ledger.sql','0002_device_automation.sql','0003_automation_command_ledger.sql','0004_guide_scope.sql'];
// Canonical migrations contain no semicolons in SQL literals; migration 0004's
// trigger is the last statement and is submitted intact to D1.
function statements(src){
 const clean=src.replace(/--[^\n]*/g,'').trim();
 const ix=clean.indexOf('CREATE TRIGGER');
 const prefix=ix<0?clean:clean.slice(0,ix);
 const sql=prefix.split(';').map(s=>s.trim()).filter(Boolean);
 if(ix>=0)sql.push(clean.slice(ix).trim());
 return sql;
}
const command=(operation,expectedRevision,rest={})=>({commandId:crypto.randomUUID(),operation,expectedRevision,...rest});
const keys=()=>crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
const publicKey=k=>crypto.subtle.exportKey('jwk',k.publicKey);
const sig=async(k,id,nonce)=>Buffer.from(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},k.privateKey,new TextEncoder().encode(`managed-app:hoa-nhap-nga:guide.read:prepare:${id}:${nonce}`))).toString('base64url');

test('guide: actual local Workerd D1, canonical migrations, shared registry, crypto, batch and races', {timeout:90000}, async t=>{
 const mf=new Miniflare({
  compatibilityDate:'2026-05-22',compatibilityFlags:['nodejs_compat'],
  modules:[
   {type:'ESModule',path:'guide-test-worker.mjs',contents:worker},
   {type:'ESModule',path:'guide-scope.server.mjs',contents:read('lib/guide-scope.server.mjs')},
   {type:'ESModule',path:'device-registry.server.mjs',contents:transpile('lib/device-registry.server.ts',[['"./device-automation.server"','"./device-automation.server.mjs"']])},
   {type:'ESModule',path:'device-automation.server.mjs',contents:transpile('lib/device-automation.server.ts',[['"./device-registry.server"','"./device-registry.server.mjs"']])}
  ],d1Databases:{DB:'guide-test-local'},bindings:{RU_LIFE_CONTROL_SERVICE_SECRET:'fixture-only-local-secret-not-a-real-credential'}
 });
 t.after(()=>mf.dispose());
 const db=await mf.getD1Database('DB'),now=Date.now();
 for(const file of files)await db.batch(statements(read('drizzle/'+file)).map(s=>db.prepare(s)));
 const query=async(q,...args)=>db.prepare(q).bind(...args).first();
 const call=async(action,args={})=>{
  const r=await mf.dispatchFetch('https://guide.test.invalid/',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,now,...args})});
  return {status:r.status,...await r.json()};
 };
 const ok=async(action,args={})=>{const r=await call(action,args);assert.equal(r.status,200,JSON.stringify(r));return r.value};
 const admin=p=>ok('control',{command:p});
 const rejected=async(action,args,code)=>{const r=await call(action,args);assert.ok(r.status>=400,JSON.stringify(r));assert.equal(r.code,code);return r};
 const pair=await keys(),key=await publicKey(pair);
 let id,token;
 await t.test('canonical D1 migration closed by default; real registration never auto-approves guide device',async()=>{
  assert.equal((await query("SELECT enabled FROM ru_life_guide_links WHERE id='prepare'")).enabled,0);
  await rejected('register',{key},'LINK_INACTIVE');
  await db.prepare("INSERT INTO ru_life_automation(id,auto_approve_devices,revision) VALUES(1,1,7)").run();
  const open=command('set-link',1,{enabled:true,expiresAt:now+3600000});
  assert.equal((await admin(open)).replayed,false);
  assert.equal((await admin(open)).replayed,true);
  assert.equal((await query('SELECT COUNT(*) n FROM ru_life_guide_commands')).n,1);
  assert.equal((await query("SELECT COUNT(*) n FROM ru_life_audit_log WHERE action='guide_control'")).n,1);
  const d=await ok('register',{key,profile:{userAgent:'test',userName:'not-stored',passport:'not-stored'}});
  id=d.deviceId;
  assert.equal(d.state,'pending');
  assert.deepEqual(await query('SELECT status,user_name,user_code,edit_enabled FROM ru_life_devices WHERE device_id=?',id),{status:'pending',user_name:null,user_code:null,edit_enabled:0});
  await rejected('legacy-challenge',{id},'DEVICE_PENDING');
  assert.equal((await query('SELECT COUNT(*) n FROM ru_life_sessions WHERE device_id=?',id)).n,0);
  assert.equal((await query('SELECT revision FROM ru_life_automation WHERE id=1')).revision,7);
  const legacy=await ok('legacy-register',{key:await publicKey(await keys())});
  assert.equal(legacy.status,'approved');
  await admin(command('approve',1,{deviceId:id}));
 });
 await t.test('real P-256 concurrent replay: exactly one guide session; legacy token rejected',async()=>{
  const {challenge}=await ok('challenge',{id});
  const signature=await sig(pair,id,challenge);
  const results=await Promise.all([call('authorize',{id,challenge,signature}),call('authorize',{id,challenge,signature})]);
  assert.equal(results.filter(r=>r.status===200).length,1,JSON.stringify(results));
  assert.equal(results.find(r=>r.status!==200).code,'CHALLENGE_EXPIRED_OR_REPLAYED');
  token=results.find(r=>r.status===200).value;
  assert.equal((await ok('read',{token})).scope,'guide.read');
  await rejected('legacy-token',{token},'INVALID_ACCESS_TOKEN');
  await rejected('legacy-challenge',{id},'DEVICE_PENDING');
  const snapshot=await ok('list');
  assert.equal(snapshot.devices[0].active,1);
  assert.deepEqual(Object.keys(snapshot.devices[0]).sort(),['active','deviceClass','deviceCode','deviceId','lastSeenAt','revision','state'].sort());
 });
 await t.test('D1 concurrent command, stale revision, replay and global block trigger',async()=>{
  const a=command('revoke',2,{deviceId:id}),b=command('revoke',2,{deviceId:id});
  const rs=await Promise.all([call('control',{command:a}),call('control',{command:b})]);
  assert.equal(rs.filter(r=>r.status===200).length,1,JSON.stringify(rs));
  assert.equal(rs.find(r=>r.status!==200).code,'GUIDE_REVISION_CONFLICT');
  assert.equal(await ok('read',{token}),null);
  const win=rs[0].status===200?a:b;
  assert.equal((await admin(win)).replayed,true);
  assert.equal((await query('SELECT revision FROM ru_life_guide_grants WHERE device_id=?',id)).revision,3);
  assert.equal((await query('SELECT COUNT(*) n FROM ru_life_guide_commands')).n,3);
  await db.prepare("UPDATE ru_life_devices SET status='blocked' WHERE device_id=?").bind(id).run();
  await db.prepare("UPDATE ru_life_devices SET status='pending' WHERE device_id=?").bind(id).run();
  assert.equal((await query('SELECT state FROM ru_life_guide_grants WHERE device_id=?',id)).state,'blocked');
  await rejected('challenge',{id},'GUIDE_NOT_APPROVED');
 });
 await t.test('D1 atomic audit failure rolls back command and grant; link close/reopen invalidates old token',async()=>{
  await admin(command('reset',4,{deviceId:id}));
  await admin(command('approve',5,{deviceId:id}));
  const {challenge}=await ok('challenge',{id});
  const newToken=await ok('authorize',{id,challenge,signature:await sig(pair,id,challenge)});
  const n=(await query('SELECT COUNT(*) n FROM ru_life_guide_commands')).n;
  await db.prepare("CREATE TRIGGER guide_test_audit_failure BEFORE INSERT ON ru_life_audit_log WHEN NEW.action='guide_control' BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END;").run();
  const failed=await call('control',{command:command('block',6,{deviceId:id})});
  assert.ok(failed.status>=400,JSON.stringify(failed));
  assert.deepEqual(await query('SELECT state,revision FROM ru_life_guide_grants WHERE device_id=?',id),{state:'approved',revision:6});
  assert.equal((await query('SELECT COUNT(*) n FROM ru_life_guide_commands')).n,n);
  await db.prepare('DROP TRIGGER guide_test_audit_failure').run();
  await admin(command('set-link',2,{enabled:false,expiresAt:0}));
  await admin(command('set-link',3,{enabled:true,expiresAt:now+3600000}));
  assert.equal(await ok('read',{token:newToken}),null);
  assert.equal((await query('SELECT COUNT(*) n FROM ru_life_sessions WHERE device_id=?',id)).n,0);
 });
 await t.test('bounded sessions: replacement, expired pruning, preserved device last seen',async()=>{
  const issue=async(at)=>{const {challenge}=await ok('challenge',{id,now:at});return ok('authorize',{id,challenge,signature:await sig(pair,id,challenge),now:at})};
  const old=await issue(now),fresh=await issue(now+1);
  assert.equal(await ok('read',{token:old,now:now+1}),null);
  assert.equal((await query('SELECT COUNT(*) n FROM ru_life_guide_sessions WHERE device_id=?',id)).n,1);
  assert.ok(await ok('read',{token:fresh,now:now+60002}));
  assert.equal((await query('SELECT last_seen_at FROM ru_life_guide_grants WHERE device_id=?',id)).last_seen_at,now+60002);
  await issue(now+900003);
  assert.equal(await ok('read',{token:fresh,now:now+900003}),null);
  assert.equal((await query('SELECT COUNT(*) n FROM ru_life_guide_sessions WHERE device_id=?',id)).n,1);
 });
 await t.test('admission ceiling: concurrent final-slot requests do not create orphan HN devices',async()=>{
  // Fill 198 additional slots with synthetic rows; do not invoke external services.
  for(let i=1;i<=198;i+=20){
   const entries=[];
   for(let j=i;j<=Math.min(i+19,198);j++){
    const d=j.toString(16).padStart(64,'f');
    entries.push(db.prepare("INSERT INTO ru_life_devices(device_id,display_code,public_key_jwk) VALUES(?,?,?)").bind(d,'HN-fixture-'+j,'{}'));
    entries.push(db.prepare("INSERT INTO ru_life_guide_grants VALUES(?,'prepare','pending',1,?)").bind(d,now));
   }
   await db.batch(entries);
  }
  const keyA=await publicKey(await keys()),keyB=await publicKey(await keys());
  const before=(await query('SELECT COUNT(*) n FROM ru_life_devices')).n;
  const rs=await Promise.all([call('register',{key:keyA}),call('register',{key:keyB})]);
  assert.equal(rs.filter(r=>r.status===200).length,1,JSON.stringify(rs));
  assert.equal(rs.find(r=>r.status!==200).code,'GUIDE_ADMISSION_LIMIT');
  assert.equal((await query('SELECT COUNT(*) n FROM ru_life_guide_grants')).n,200);
  assert.equal((await query('SELECT COUNT(*) n FROM ru_life_devices')).n,before+1);
  assert.equal((await ok('register',{key})).deviceId,id);
  const legacy=await ok('legacy-register',{key:await publicKey(await keys())});
  assert.equal(legacy.status,'approved');
 });

 await t.test('concurrent session ceiling: one final slot; replacement at full capacity is allowed',async()=>{
  // The preceding case seeded 198 pending devices. Use 18 as approved fixture sessions.
  for(let i=1;i<=18;i++){
   const d=i.toString(16).padStart(64,'f');
   await db.batch([db.prepare("UPDATE ru_life_guide_grants SET state='approved' WHERE device_id=?").bind(d),db.prepare("INSERT INTO ru_life_guide_sessions VALUES(?,?,'prepare',1,4,?,?)").bind('fixture-session-'+i,d,now+3600000,now)]);
  }
  const last=await ok('register',{key});assert.equal(last.deviceId,id);
  const second=await keys(),secondKey=await publicKey(second);
  // Convert one pending fixture device to a real key-bearing device without adding capacity.
  const seeded='19'.padStart(64,'f');
  await db.prepare('DELETE FROM ru_life_devices WHERE device_id=?').bind(seeded).run();
  const d=await ok('register',{key:secondKey});await admin(command('approve',1,{deviceId:d.deviceId}));
  const third=await keys(),thirdKey=await publicKey(third);
  await db.prepare('DELETE FROM ru_life_devices WHERE device_id=?').bind('1a'.padStart(64,'f')).run();
  const e=await ok('register',{key:thirdKey});await admin(command('approve',1,{deviceId:e.deviceId}));
  const getProof=async (d,k)=>{const {challenge}=await ok('challenge',{id:d.deviceId,now:now+900010});return {id:d.deviceId,challenge,signature:await sig(k,d.deviceId,challenge),now:now+900010}};
  const proofs=await Promise.all([getProof(d,second),getProof(e,third)]);
  const result=await Promise.all(proofs.map(p=>call('authorize',p)));
  assert.equal(result.filter(x=>x.status===200).length,1,JSON.stringify(result));assert.equal(result.find(x=>x.status!==200).code,'GUIDE_SESSION_LIMIT');
  const winner=result[0].status===200?d:e,k=result[0].status===200?second:third;
  const fresh=await ok('authorize',await getProof(winner,k));
  assert.ok(await ok('read',{token:fresh,now:now+900010}));
 });

});
