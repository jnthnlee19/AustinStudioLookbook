import { bookingStore, readBooking, writeBooking } from './lib/studio-booking-storage.mjs';
import { emailConfig, sendBookingEmail } from './lib/studio-booking-email.mjs';

export const config={schedule:'* * * * *'};

export default async ()=>{
  const settings=emailConfig();
  if (!settings) return new Response(null,{status:204});
  const store=bookingStore();
  const state=await readBooking(store);
  const cutoff=Date.now()-23*60*60*1000;
  const pending=(state.emailOutbox ?? []).filter(row=>row.createdAt>cutoff).slice(0,8);
  const delivered=new Set();
  await Promise.all(pending.map(async row=>{
    try {
      await sendBookingEmail(settings,row);
      delivered.add(row.id);
    } catch(error) {
      console.error(error.message);
    }
  }));
  if (delivered.size || state.emailOutbox?.some(row=>row.createdAt<=cutoff)) {
    await writeBooking(store,async(latest,save)=>{
      const outbox=latest.emailOutbox ?? [];
      const expired=outbox.filter(row=>row.createdAt<=cutoff && !delivered.has(row.id));
      if (expired.length) console.error(`Expired Studio booking notifications: ${expired.length}`);
      await save({...latest,emailOutbox:outbox.filter(row=>row.createdAt>cutoff && !delivered.has(row.id))});
    });
  }
  return new Response(null,{status:204});
};
