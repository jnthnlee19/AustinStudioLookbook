const hub = 'https://austinstudiolookbook.netlify.app/';
const endpoint = new URL('/studio-booking-notification.html', hub);

export function emailConfig() {
  // This variable is scoped to Production Functions. The receiver is set in Netlify Forms.
  return process.env.STUDIO_BOOKING_TO ? { endpoint } : null;
}

export async function sendBookingEmail(config,event,fetcher=fetch) {
  const response=await fetcher(config.endpoint,{
    method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({
      'form-name':'studio-booking-request',
      'bot-field':'',
      'request-id':event.id,
      message:`A new appointment request is ready to review in Studio Hub: ${hub}#hub-booking`
    }),
    signal:AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error(`Netlify Forms returned HTTP ${response.status}.`);
}

