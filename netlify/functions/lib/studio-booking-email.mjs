import { names } from './studio-booking-schedule.mjs';

const endpoint = new URL('https://austinstudiolookbook.netlify.app/studio-booking-notification.html');
const appointmentDate = new Intl.DateTimeFormat('en-US', {
  weekday:'long', month:'long', day:'numeric', year:'numeric', timeZone:'UTC'
});
const appointmentTime = new Intl.DateTimeFormat('en-US', {
  hour:'numeric', minute:'2-digit', timeZone:'UTC'
});
const oneLine = value => String(value ?? '').replace(/\s+/g,' ').trim();

export function emailConfig() {
  // This variable enables the production worker. Netlify Forms sets the recipients.
  return process.env.STUDIO_BOOKING_TO ? { endpoint } : null;
}

export async function sendBookingEmail(config,event,fetcher=fetch) {
  const customer=event.customer ?? {};
  const appointment=event.appointment ?? {};
  const date=new Date(`${appointment.date}T12:00:00Z`);
  const time=new Date(Date.UTC(2000,0,1,0,appointment.time));
  const requestedTime=Number.isFinite(date.getTime()) && Number.isFinite(time.getTime())
    ? `${appointmentDate.format(date)} at ${appointmentTime.format(time)} Central time`
    : '';
  const lines=[
    'A customer requested a Studio appointment.',
    '',
    ...[
      ['Customer',customer.name],
      ['Community',customer.community],
      ['Address',customer.address],
      ['Plan',customer.plan],
      ['Appointment',names[appointment.type]],
      ['Requested appointment',requestedTime],
      ['Consultant',appointment.consultant]
    ].filter(([,value])=>oneLine(value)).map(([label,value])=>`${label}: ${oneLine(value)}`)
  ];
  const response=await fetcher(config.endpoint,{
    method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({
      'form-name':'studio-booking-request',
      'bot-field':'',
      'request-id':event.id,
      message:lines.join('\n')
    }),
    signal:AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error(`Netlify Forms returned HTTP ${response.status}.`);
}
