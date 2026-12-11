// Server-only D1 implementation. Existing HN registry is the identity authority.
const LINK='prepare', TTL=15*60*1000, enc=new TextEncoder();
// Conservative candidate ceiling, not a measured Cloudflare capacity guarantee.
export const GUIDE_DEVICE_LIMIT=200;
const GUIDE_CONCURRENT_LIMIT=20;
const validId=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const random=()=>b64(crypto.getRandomValues(new Uint8Array(32)));
function b64(a){return btoa(String.fromCharCode(...new Uint8Array(a))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','')}
function decode(s){if(typeof s!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(s))throw new GuideError(400,'INVALID_SIGNATURE');return Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/').padEnd(88,'=')),c=>c.charCodeAt(0))}
async function hash(s){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s)))].map(x=>x.toString(16).padStart(2,'0')).join('')}
export class GuideError extends Error{constructor(status,code){super(code);this.status=status;this.code=code}}
const deny=(status,code)=>{throw new GuideError(status,code)};
const sql=(db,q,...args)=>db.prepare(q).bind(...args);
const changed=r=>Number(r.meta?.changes)===1;
const active=`g.state='approved' AND d.status<>'blocked' AND l.enabled=1 AND l.expires_at>?`;
async function link(db,now){const l=await sql(db,'SELECT * FROM ru_life_guide_links WHERE id=?',LINK).first();if(!l||l.enabled!==1||l.expires_at<=now)deny(403,'LINK_INACTIVE');return l}
async function grant(db,id,now){if(!validId(id))deny(400,'INVALID_DEVICE');const row=await sql(db,`SELECT g.revision AS grant_rev,l.revision AS link_rev,d.public_key_jwk,d.display_code FROM ru_life_guide_grants g JOIN ru_life_devices d ON d.device_id=g.device_id JOIN ru_life_guide_links l ON l.id=g.link_id WHERE g.device_id=? AND g.link_id=? AND ${active}`,id,LINK,now).first();if(!row)deny(403,'GUIDE_NOT_APPROVED');return row}
export async function registerGuide(db,register,publicKey,profile,now=Date.now()){
 await link(db,now); // Never register from a disabled link.
 if(!publicKey||publicKey.kty!=='EC'||publicKey.crv!=='P-256'||typeof publicKey.x!=='string'||typeof publicKey.y!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(publicKey.x)||!/^[A-Za-z0-9_-]{43}$/.test(publicKey.y)||'d' in publicKey)deny(400,'INVALID_DEVICE_KEY');
 try{await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:publicKey.x,y:publicKey.y},{name:'ECDSA',namedCurve:'P-256'},false,['verify']);}catch{deny(400,'INVALID_DEVICE_KEY');}
 const safeProfile={userAgent:typeof profile?.userAgent==='string'?profile.userAgent.slice(0,500):'',touchPoints:Math.min(20,Math.max(0,Number(profile?.touchPoints)||0)),coarsePointer:profile?.coarsePointer===true};
 const device=await register(publicKey,safeProfile,true,now); // true = suppress full-app automatic approval, even when enabled globally.
 if(!validId(device.deviceId)||device.status==='blocked')deny(403,'DEVICE_BLOCKED');
 await sql(db,`INSERT OR IGNORE INTO ru_life_guide_grants(device_id,link_id,state,last_seen_at) SELECT d.device_id,l.id,'pending',? FROM ru_life_devices d CROSS JOIN ru_life_guide_links l WHERE d.device_id=? AND d.status<>'blocked' AND l.id=? AND l.enabled=1 AND l.expires_at>? AND (SELECT COUNT(*) FROM ru_life_guide_grants WHERE link_id=l.id)<?`,now,device.deviceId,LINK,now,GUIDE_DEVICE_LIMIT).run();
 const g=await sql(db,'SELECT state FROM ru_life_guide_grants WHERE device_id=? AND link_id=?',device.deviceId,LINK).first();if(!g){await link(db,now);deny(429,'GUIDE_ADMISSION_LIMIT');}
 return {deviceId:device.deviceId,deviceCode:device.deviceCode,state:g.state};
}
export async function challengeGuide(db,id,now=Date.now()){
 const g=await grant(db,id,now),nonce=random();
 await db.batch([sql(db,'DELETE FROM ru_life_guide_challenges WHERE expires_at<=? OR (device_id=? AND link_id=?)',now,id,LINK),sql(db,'INSERT INTO ru_life_guide_challenges VALUES(?,?,?,?,?,?)',nonce,id,LINK,g.grant_rev,g.link_rev,now+120000)]);
 return {challenge:nonce,expiresAt:now+120000};
}
export async function authorizeGuide(db,id,nonce,signature,now=Date.now()){
 if(typeof nonce!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(nonce))deny(400,'INVALID_CHALLENGE');
 const g=await grant(db,id,now);
 const key=await crypto.subtle.importKey('jwk',JSON.parse(g.public_key_jwk),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const ok=await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,decode(signature),enc.encode(`managed-app:hoa-nhap-nga:guide.read:${LINK}:${id}:${nonce}`));if(!ok)deny(403,'DEVICE_PROOF_INVALID');
 const consumed=await sql(db,'DELETE FROM ru_life_guide_challenges WHERE nonce=? AND device_id=? AND link_id=? AND grant_rev=? AND link_rev=? AND expires_at>?',nonce,id,LINK,g.grant_rev,g.link_rev,now).run();if(!changed(consumed))deny(403,'CHALLENGE_EXPIRED_OR_REPLAYED');
 const token=random(),tokenHash=await hash(token);
 // Recheck grant/link/current device in INSERT so a concurrent revoke cannot mint usable access.
 const results=await db.batch([sql(db,`INSERT INTO ru_life_guide_sessions SELECT ?,g.device_id,g.link_id,g.revision,l.revision,MIN(?,l.expires_at),? FROM ru_life_guide_grants g JOIN ru_life_devices d ON d.device_id=g.device_id JOIN ru_life_guide_links l ON l.id=g.link_id WHERE g.device_id=? AND g.link_id=? AND g.revision=? AND l.revision=? AND ${active} AND (SELECT COUNT(*) FROM ru_life_guide_sessions s JOIN ru_life_guide_grants other ON other.device_id=s.device_id AND other.link_id=s.link_id JOIN ru_life_devices od ON od.device_id=s.device_id WHERE s.link_id=g.link_id AND s.device_id<>g.device_id AND s.link_rev=l.revision AND s.grant_rev=other.revision AND other.state='approved' AND od.status<>'blocked' AND s.expires_at>?)<?`,tokenHash,now+TTL,now,id,LINK,g.grant_rev,g.link_rev,now,now,GUIDE_CONCURRENT_LIMIT),sql(db,'DELETE FROM ru_life_guide_sessions WHERE expires_at<=? OR (device_id=? AND link_id=? AND token_hash<>? AND EXISTS(SELECT 1 FROM ru_life_guide_sessions WHERE token_hash=?))',now,id,LINK,tokenHash,tokenHash),sql(db,'UPDATE ru_life_guide_grants SET last_seen_at=MAX(last_seen_at,?) WHERE device_id=? AND link_id=? AND EXISTS(SELECT 1 FROM ru_life_guide_sessions WHERE token_hash=?)',now,id,LINK,tokenHash)]);if(!changed(results[0])){const current=await grant(db,id,now);if(current.grant_rev!==g.grant_rev||current.link_rev!==g.link_rev)deny(403,'GUIDE_NOT_APPROVED');deny(429,'GUIDE_SESSION_LIMIT');}return token;
}
export async function readGuide(db,token,now=Date.now()){
 if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
 const h=await hash(token);const row=await sql(db,`SELECT s.device_id,d.display_code,s.expires_at,s.last_seen_at FROM ru_life_guide_sessions s JOIN ru_life_guide_grants g ON g.device_id=s.device_id AND g.link_id=s.link_id JOIN ru_life_devices d ON d.device_id=s.device_id JOIN ru_life_guide_links l ON l.id=s.link_id WHERE s.token_hash=? AND s.link_id=? AND s.expires_at>? AND s.grant_rev=g.revision AND s.link_rev=l.revision AND ${active}`,h,LINK,now,now).first();
 if(!row)return null;if(row.last_seen_at<=now-60000)await db.batch([sql(db,'UPDATE ru_life_guide_sessions SET last_seen_at=? WHERE token_hash=? AND last_seen_at<=?',now,h,now-60000),sql(db,'UPDATE ru_life_guide_grants SET last_seen_at=? WHERE device_id=? AND link_id=? AND last_seen_at<=? AND EXISTS(SELECT 1 FROM ru_life_guide_sessions WHERE token_hash=?)',now,row.device_id,LINK,now-60000,h)]);return {deviceId:row.device_id,deviceCode:row.display_code,expiresAt:row.expires_at,scope:'guide.read'};
}
export async function listGuide(db,now=Date.now()){
 const l=await sql(db,'SELECT id,enabled,expires_at,revision FROM ru_life_guide_links WHERE id=?',LINK).first();if(!l)deny(503,'GUIDE_MIGRATION_REQUIRED');
 const {results}=await sql(db,`SELECT d.device_id AS deviceId,d.display_code AS deviceCode,d.device_class AS deviceClass,g.state,g.revision,MAX(g.last_seen_at,COALESCE((SELECT MAX(s.last_seen_at) FROM ru_life_guide_sessions s WHERE s.device_id=g.device_id AND s.link_id=g.link_id),0)) AS lastSeenAt,CASE WHEN d.status<>'blocked' AND g.state='approved' AND l.enabled=1 AND l.expires_at>? AND EXISTS(SELECT 1 FROM ru_life_guide_sessions s WHERE s.device_id=g.device_id AND s.link_id=g.link_id AND s.grant_rev=g.revision AND s.link_rev=l.revision AND s.expires_at>? AND s.last_seen_at>?) THEN 1 ELSE 0 END AS active FROM ru_life_guide_grants g JOIN ru_life_devices d ON d.device_id=g.device_id JOIN ru_life_guide_links l ON l.id=g.link_id WHERE g.link_id=? ORDER BY lastSeenAt DESC`,now,now,now-150000,LINK).all();
 return {link:l,devices:results}; // no names, user codes, travel data, costs or notes
}
export async function controlGuide(db,identity,p,now=Date.now()){
 if(!identity||!['publisher','owner'].includes(identity.role)||!identity.controlDeviceId||!identity.ticketId)deny(403,'GUIDE_CONTROL_FORBIDDEN');
 if(typeof p.commandId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.commandId)||!Number.isSafeInteger(p.expectedRevision)||p.expectedRevision<1)deny(400,'INVALID_COMMAND');
 const isLink=p.operation==='set-link';if(isLink&&identity.role!=='owner')deny(403,'OWNER_REQUIRED');
 if(isLink?(typeof p.enabled!=='boolean'||!Number.isSafeInteger(p.expiresAt)||p.expiresAt<0||p.enabled&&p.expiresAt<=now):(!validId(p.deviceId)||!['approve','block','reset','revoke'].includes(p.operation)))deny(400,'INVALID_COMMAND');
 const payload=JSON.stringify(isLink?[p.operation,p.expectedRevision,p.enabled,p.expiresAt]:[p.operation,p.expectedRevision,p.deviceId]);
 const prior=await sql(db,'SELECT payload,actor,result_json FROM ru_life_guide_commands WHERE command_id=?',p.commandId).first();if(prior){if(prior.payload!==payload||prior.actor!==identity.actor)deny(409,'COMMAND_CONFLICT');return {replayed:true,...JSON.parse(prior.result_json)}}
 const result={revision:p.expectedRevision+1,operation:p.operation};
 const mutation=isLink?sql(db,`UPDATE ru_life_guide_links SET enabled=?,expires_at=?,revision=revision+1 WHERE id=? AND revision=? AND NOT EXISTS(SELECT 1 FROM ru_life_guide_commands WHERE command_id=?)`,+p.enabled,p.expiresAt,LINK,p.expectedRevision,p.commandId):sql(db,`UPDATE ru_life_guide_grants SET state=CASE ? WHEN 'approve' THEN 'approved' WHEN 'block' THEN 'blocked' WHEN 'reset' THEN 'pending' ELSE state END,revision=revision+1 WHERE device_id=? AND link_id=? AND revision=? AND (?<>'approve' OR (state='pending' AND EXISTS(SELECT 1 FROM ru_life_devices d WHERE d.device_id=ru_life_guide_grants.device_id AND d.status<>'blocked'))) AND NOT EXISTS(SELECT 1 FROM ru_life_guide_commands WHERE command_id=?)`,p.operation,p.deviceId,LINK,p.expectedRevision,p.operation,p.commandId);
 const results=await db.batch([mutation,sql(db,`INSERT INTO ru_life_guide_commands SELECT ?,?,?,?,? WHERE changes()=1`,p.commandId,payload,identity.actor,JSON.stringify(result),now),sql(db,`INSERT INTO ru_life_audit_log(actor,action,target,detail_json) SELECT ?,'guide_control',?,? WHERE changes()=1`,identity.actor,isLink?LINK:p.deviceId,JSON.stringify({commandId:p.commandId,...result}))]);
 if(!changed(results[0])){const again=await sql(db,'SELECT payload,actor,result_json FROM ru_life_guide_commands WHERE command_id=?',p.commandId).first();if(again?.payload===payload&&again.actor===identity.actor)return {replayed:true,...JSON.parse(again.result_json)};deny(409,'GUIDE_REVISION_CONFLICT')}
 return {replayed:false,...result};
}
