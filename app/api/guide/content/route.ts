import {guideSession,privateHeaders,errorResponse} from '@/lib/guide-http.server';
import { GUIDE_HTML } from '@/lib/guide-content.server';
export const dynamic='force-dynamic';
export async function GET(request:Request){try{
 if(!await guideSession())return new Response(null,{status:303,headers:{...privateHeaders,location:new URL('/guide',request.url).href}});
 const nonce=Array.from(crypto.getRandomValues(new Uint8Array(24)),b=>b.toString(16).padStart(2,'0')).join('');
 const heartbeat=`<script nonce="${nonce}">let checking=false;const conceal=()=>{document.body.style.visibility='hidden'};async function checkGuide(){if(checking)return;checking=true;const c=new AbortController();const timeout=setTimeout(()=>c.abort(),8000);try{const r=await fetch('/api/guide/session',{cache:'no-store',credentials:'same-origin',signal:c.signal});if(r.ok){if(document.visibilityState==='visible')document.body.style.visibility='';return;}}catch{}finally{clearTimeout(timeout);checking=false;}conceal();document.body.replaceChildren();location.replace('/guide');}setInterval(()=>{if(document.visibilityState==='visible')void checkGuide()},30000);window.addEventListener('pagehide',conceal);window.addEventListener('pageshow',()=>{conceal();void checkGuide()});document.addEventListener('visibilitychange',()=>{conceal();if(document.visibilityState==='visible')void checkGuide()});</script>`;
 const content=GUIDE_HTML.replaceAll('<script>',`<script nonce="${nonce}">`).replace('</body>',heartbeat+'</body>');
 return new Response(content,{headers:{...privateHeaders,'content-type':'text/html; charset=utf-8','content-security-policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`}});
}catch(e){return errorResponse(e)}}
