import { bookingStore, readBooking, writeBooking } from './lib/studio-booking-storage.mjs';
import { emailConfig, sendBookingEmail } from './lib/studio-booking-email.mjs';

export const config={schedule:'* * * * *'};

export default async ()=>{
  const settings=emailConfig();
  if (!settings) return new Response(null,{status:204});
  const store=bookingStore();
  if (!(await readBooking(store)).emailOutbox?.length) return new Response(null,{status:204});

  // Forms does not have an idempotency key. Claim requests before submission so
  // concurrent runs or an ambiguous network timeout cannot send duplicate alerts.
  const pending=await writeBooking(store,async(state,save)=>{
    const outbox=state.emailOutbox ?? [];
    if (!outbox.length) return [];
    const batch=outbox.slice(0,8);
    await save({...state,emailOutbox:outbox.slice(batch.length)});
    return batch;
  });
  await Promise.all(pending.map(async row=>{
    try {
      await sendBookingEmail(settings,row);
    } catch(error) {
      console.error('Studio Booking notification failed for request',row.id,error.message);
    }
  }));
  return new Response(null,{status:204});
};
