import { createHash, timingSafeEqual } from 'node:crypto';
import { handleBooking } from './lib/studio-booking-core.mjs';
import { bookingStore, readBooking, writeBooking } from './lib/studio-booking-storage.mjs';
import { emailConfig } from './lib/studio-booking-email.mjs';

function studioAuthorized(request) {
  const password=process.env.PROTECTED_PAGE_PASSWORD;
  const cookie=request.headers.get('cookie')?.match(/(?:^|;\s*)austin_studio_dashboard_auth=([0-9a-f]{64})(?:;|$)/)?.[1];
  return Boolean(password && cookie && timingSafeEqual(Buffer.from(cookie,'hex'),createHash('sha256').update(password).digest()));
}
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});

export default async request=>{
  const url=new URL(request.url);
  const route=url.searchParams.get('route');
  if (!['studio','booking'].includes(route)) return json({error:'Page not found.'},404);
  if (route==='studio' && !studioAuthorized(request)) return json({error:'Sign in to the Studio Hub to view booking.'},401);
  if (!['GET','POST'].includes(request.method)) return json({error:'Method not allowed.'},405);
  try {
    const store=bookingStore();
    const path='/api/'+route;
    if (request.method==='GET') return json(handleBooking(await readBooking(store),path,'GET',url));
    if (request.headers.get('origin')!==url.origin || !request.headers.get('content-type')?.startsWith('application/json')) {
      return json({error:'Invalid request origin.'},403);
    }
    const body=await request.text();
    if (Buffer.byteLength(body)>12000) return json({error:'Request too large.'},413);
    let input;
    try {input=JSON.parse(body);} catch {return json({error:'Invalid request.'},400);}
    if (!input || typeof input!=='object' || Array.isArray(input)) return json({error:'Invalid request.'},400);
    return await writeBooking(store,async(state,save)=>{
      let next;
      const result=handleBooking({...state,notificationsEnabled:Boolean(emailConfig())},path,'POST',url,input,value=>{next=value;});
      if (next) {
        delete next.notificationsEnabled;
        await save(next);
      }
      return json(result);
    });
  } catch(error) {
    if (!error.status) console.error('Studio booking request failed.',error.message);
    return json({error:error.status ? error.message : 'Booking could not be updated. Please try again.'},error.status || 500);
  }
};
