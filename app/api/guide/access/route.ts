import {cookies} from 'next/headers';
import {getRuLifeDatabase,registerRuLifeDevice} from '@/lib/device-registry.server';
import {registerGuide,challengeGuide,authorizeGuide,GuideError} from '@/lib/guide-scope.server.mjs';
import {GUIDE_COOKIE,json,errorResponse,requireSameOrigin} from '@/lib/guide-http.server';
export const dynamic='force-dynamic';
export async function POST(request:Request){try{
 requireSameOrigin(request); const body=await request.json(); const db=await getRuLifeDatabase();
 if(body.action==='register')return json(await registerGuide(db,registerRuLifeDevice,body.publicKey,{userAgent:request.headers.get('user-agent')??'',touchPoints:body.profile?.touchPoints,coarsePointer:body.profile?.coarsePointer}));
 if(body.action==='challenge')return json(await challengeGuide(db,body.deviceId));
 if(body.action==='authorize'){
  const token=await authorizeGuide(db,body.deviceId,body.challenge,body.signature);
  (await cookies()).set(GUIDE_COOKIE,token,{httpOnly:true,secure:true,sameSite:'strict',path:'/api/guide',maxAge:900});return json({ok:true});
 }
 throw new GuideError(400,'INVALID_ACTION');
}catch(e){return errorResponse(e)}}
