import {controlPreflight,controlResponse,requireControlService,withControlCors} from '@/lib/control-auth.server';
import {getRuLifeDatabase} from '@/lib/device-registry.server';
import {controlGuide,listGuide} from '@/lib/guide-scope.server.mjs';
import {errorResponse} from '@/lib/guide-http.server';
export const dynamic='force-dynamic';
export function OPTIONS(request:Request){return controlPreflight(request)}
export async function GET(request:Request){try{const identity=await requireControlService(request);if(!identity.controlDeviceId||!identity.ticketId)return controlResponse({ok:false,code:'GUIDE_TICKET_REQUIRED'},403,request);return controlResponse({ok:true,...await listGuide(await getRuLifeDatabase())},200,request)}catch(e){return withControlCors(request,errorResponse(e))}}
export async function POST(request:Request){try{const identity=await requireControlService(request);const db=await getRuLifeDatabase();const result=await controlGuide(db,identity,await request.json());return controlResponse({ok:true,result,...await listGuide(db)},200,request)}catch(e){return withControlCors(request,errorResponse(e))}}
