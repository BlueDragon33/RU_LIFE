import {guideSession,json,errorResponse} from '@/lib/guide-http.server';
export const dynamic='force-dynamic';
export async function GET(){try{const session=await guideSession();return session?json({ok:true,expiresAt:session.expiresAt}):json({ok:false,code:'GUIDE_SESSION_INACTIVE'},401)}catch(e){return errorResponse(e)}}
