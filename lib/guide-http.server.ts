import { cookies } from 'next/headers';
import { getRuLifeDatabase, RuLifeAccessError } from './device-registry.server';
import { readGuide, GuideError } from './guide-scope.server.mjs';
export const GUIDE_COOKIE='ru_life_guide_session';
export const privateHeaders={'cache-control':'private, no-store, max-age=0','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY'};
export const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{...privateHeaders,'content-security-policy':"default-src 'none'; frame-ancestors 'none'"}});
export function errorResponse(e:unknown){if(e instanceof GuideError||e instanceof RuLifeAccessError)return json({ok:false,code:e.code},e.status);return json({ok:false,code:'GUIDE_UNAVAILABLE'},503)}
export function requireSameOrigin(request:Request){if(request.headers.get('origin')!==new URL(request.url).origin)throw new GuideError(403,'ORIGIN_FORBIDDEN');}
export async function guideSession(){const store=await cookies();return readGuide(await getRuLifeDatabase(),store.get(GUIDE_COOKIE)?.value);}
