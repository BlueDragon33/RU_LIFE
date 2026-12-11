export declare const GUIDE_DEVICE_LIMIT: number;
export class GuideError extends Error { status:number; code:string; constructor(status:number,code:string); }
export function registerGuide(db:D1Database,register:(key:unknown,profile:unknown,guideOnly:boolean,now?:number)=>Promise<{deviceId:string;deviceCode:string;status:string}>,publicKey:unknown,profile:unknown,now?:number):Promise<{deviceId:string;deviceCode:string;state:string}>;
export function challengeGuide(db:D1Database,id:string,now?:number):Promise<{challenge:string;expiresAt:number}>;
export function authorizeGuide(db:D1Database,id:string,nonce:string,signature:string,now?:number):Promise<string>;
export function readGuide(db:D1Database,token:unknown,now?:number):Promise<{deviceId:string;deviceCode:string;expiresAt:number;scope:'guide.read'}|null>;
export function listGuide(db:D1Database,now?:number):Promise<{link:unknown;devices:unknown[]}>;
export function controlGuide(db:D1Database,identity:unknown,p:Record<string,unknown>,now?:number):Promise<{revision:number;operation:string;replayed:boolean}>;
