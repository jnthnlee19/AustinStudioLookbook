import { getStore } from '@netlify/blobs';
import { withBookingWriteLock } from './booking-write-lock.mjs';

export const bookingStore = () => getStore({name:'austin-studio-booking-hub',consistency:'strong'});
export const readBooking = async store => await store.get('state',{type:'json'}) ?? {customers:[],blocks:[]};
export const writeBooking = (store,callback) => withBookingWriteLock(store,async assertLease => {
  const state=await readBooking(store);
  return callback(state,async next=>{
    assertLease();
    await store.setJSON('state',next);
  });
});
