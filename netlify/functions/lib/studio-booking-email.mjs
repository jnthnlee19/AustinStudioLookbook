import { names } from './studio-booking-schedule.mjs';

export function emailConfig() {
  const {RESEND_API_KEY:key,STUDIO_BOOKING_FROM:from,STUDIO_BOOKING_TO:to}=process.env;
  return key && from && to ? {key,from,to} : null;
}

export async function sendBookingEmail(config,event,fetcher=fetch) {
  const {customer,appointment,id}=event;
  const {type,date,time,consultant}=appointment;
  const clock=new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit',timeZone:'UTC'})
    .format(new Date(Date.UTC(2000,0,1,0,time)));
  const text=[
    'New appointment request. Confirm in C3 and the Studio Hub.',
    '',
    `Customer: ${customer.name}`,`Community: ${customer.community || '—'}`,
    `Address: ${customer.address || '—'}`,`Plan: ${customer.plan || '—'}`,
    `Appointment: ${names[type]}`,`Requested time: ${date} at ${clock} Central`,
    `Consultant: ${consultant}`
  ].join('\n');
  const response=await fetcher('https://api.resend.com/emails',{
    method:'POST',
    headers:{Authorization:`Bearer ${config.key}`,'Content-Type':'application/json','Idempotency-Key':`studio-booking/${id}`},
    body:JSON.stringify({from:config.from,to:[config.to],subject:`Studio appointment requested | ${names[type]}`,text}),
    signal:AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error(`Booking notification provider returned HTTP ${response.status}.`);
}
