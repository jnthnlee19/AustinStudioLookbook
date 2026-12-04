import { randomBytes, randomUUID } from 'node:crypto';
import { addDays, available, bookings, calendarDay, dateValid, nextOptions, reassign, staff, studioNow, weekday, times, slotCapacity, steps, duration, nextType, appointmentFits } from './studio-booking-schedule.mjs';
const homeProLinks = [
  {label:'In person',url:'https://calendly.com/eliteinaus/kb_consultation_in_person_lv?month=2024-10'},
  {label:'Virtual',url:'https://calendly.com/eliteinaus/kb_consultation_virtual_lv?month=2024-10'},
  {label:'Virtual en español',url:'https://calendly.com/eliteinaus/kb-homepro-new-home-consult-lv-virtual-espanol?month=2025-07'}
];
const fail = (message,status=400) => Object.assign(new Error(message),{status});
function readHomeDetails(input) {
  const home = Object.fromEntries(['community','address','plan'].map(field=>[field,String(input[field] ?? '').trim()]));
  if (Object.values(home).some(value=>!value || value.length>180)) throw fail('Enter a community, address, and plan up to 180 characters each.');
  return home;
}
function customerData(customer, data) {
  return {name:customer.name,community:customer.community,address:customer.address,plan:customer.plan,nextType:nextType(customer),issued:customer.issued,deadline:addDays(customer.issued,20),
    appointments:customer.appointments,options:nextOptions(customer,data).map(({date,time})=>({date,time})),homePro:homeProLinks};
}
function day(state,date) {
  if (!dateValid(date)) throw fail('Choose a valid date.');
  return {date,rows:weekday(date) ? calendarDay(state,date) : []};
}
function listWeek(state,start) {
  return Array.from({length:7},(_,i)=>addDays(start,i)).filter(weekday)
    .map(date=>day(state,date));
}
export function handleBooking(state,path,method,url,input,commit) {
  const token = url.searchParams.get('token');
  if (path === '/api/booking') {
    const customer = state.customers.find(row=>row.token===token);
    if (!customer) throw fail('This booking link could not be found.',404);
    if (customer.archivedAt) throw fail('This booking link is paused. Contact the Design Studio if you need to schedule an appointment.',410);
    if (method==='GET') return customerData(customer,state);
    const next=structuredClone(state);
    const record=next.customers.find(row=>row.id===customer.id);
    const option=nextOptions(record,next).find(row=>row.date===input.date && row.time===input.time && row.type===input.type);
    if (!option) throw fail('That time is no longer available. Choose another time.',409);
    const {choices,...appointment}=option;
    const id=randomUUID();
    record.appointments.push({...appointment,id});
    if (state.notificationsEnabled) {
      (next.emailOutbox ??= []).push({id,createdAt:Date.now(),customer:{
        name:record.name,community:record.community,address:record.address,plan:record.plan
      },appointment});
    }
    record.appointments.sort((a,b)=>a.date.localeCompare(b.date));
    commit(next);
    return customerData(record,next);
  }
  if (path !== '/api/studio') throw fail('Page not found.',404);
  if (method==='GET') {
    const start=url.searchParams.get('start') || studioNow().date;
    if (!dateValid(start)) throw fail('Choose a valid week.');
    return { customers:state.customers,blocks:state.blocks,homePro:homeProLinks,calendar:listWeek(state,start), selectedDay:day(state,url.searchParams.get('date') || start) };
  }
  const next=structuredClone(state);
  switch(input.action) {
    case 'invite': {
      const name=String(input.name ?? '').trim();
      if (!name || name.length>120) throw fail('Enter a customer name up to 120 characters.');
      const customer={id:randomUUID(),name,...readHomeDetails(input),token:randomBytes(24).toString('base64url'),issued:studioNow().date,appointments:[]};
      next.customers.push(customer);
      commit(next);
      return {token:customer.token};
    }
    case 'block': {
      const {date,consultant}=input;
      if (!dateValid(date) || !weekday(date) || !['Studio',...staff].includes(consultant)) throw fail('Choose a weekday and who is unavailable.');
      if (next.blocks.some(block=>block.date===date && block.consultant===consultant)) throw fail('This schedule block already exists.',409);
      next.blocks.push({id:randomUUID(),date,consultant});
      break;
    }
    case 'block-slot': {
      const {date,time}=input;
      if (!dateValid(date) || !weekday(date) || ![...times.discovery,...times.selection].includes(time)) throw fail('Choose a valid appointment slot.');
      const group=calendarDay(next,date).find(row=>row.time===time);
      if (!group.slots.some(slot=>slot.status==='open') ||
        bookings(next).filter(row=>row.date===date && row.time===time).length +
        next.blocks.filter(row=>row.date===date && row.time===time).length >= slotCapacity(time)) {
        throw fail('That slot is no longer open.',409);
      }
      next.blocks.push({id:randomUUID(),date,time});
      break;
    }
    case 'manual': {
      const {date,consultant}=input;
      const clock=String(input.start ?? '');
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)) throw fail('Choose a valid start time.');
      const [hour,minute]=clock.split(':').map(Number);
      const time=hour*60+minute;
      const now=studioNow();
      if (!dateValid(date) || !weekday(date) || date<now.date || (date===now.date && time<=now.minute)) {
        throw fail('Choose a future weekday and time.');
      }
      let customer;
      if (input.customer) {
        customer=next.customers.find(row=>row.id===input.customer && row.token && !row.archivedAt);
        if (!customer || customer.appointments.length>=steps.length) throw fail('Choose a customer with a remaining appointment.');
      } else {
        const name=String(input.name ?? '').trim();
        if (!name || name.length>120) throw fail('Enter a customer name up to 120 characters.');
        customer={id:randomUUID(),name,...readHomeDetails(input),appointments:[]};
      }
      const type=customer.token ? nextType(customer) : input.type;
      if (!steps.includes(type) || !staff.includes(consultant)) {
        throw fail('Choose an appointment type and consultant.');
      }
      if (time<540 || time%30!==0 || time+duration[type]>1050) {
        throw fail('Choose a half-hour start time that fits the entire appointment between 9:00 AM and 5:30 PM.');
      }
      const appointment={id:randomUUID(),date,time,type,consultant,manual:true};
      if (customer.token && (date<customer.issued || date>addDays(customer.issued,20) || !appointmentFits(customer,appointment))) {
        throw fail('Choose a date within the deadline that keeps the appointments in order on separate weekdays. Selection and Final must use the same consultant.');
      }
      if (!available(appointment,bookings(next),next.blocks)) {
        throw fail('That time conflicts with a booking, a block, or the Studio scheduling rules.',409);
      }
      customer.appointments.push(appointment);
      customer.appointments.sort((a,b)=>a.date.localeCompare(b.date));
      if (!customer.token) next.customers.push(customer);
      break;
    }
    case 'cancel': {
      const customer=next.customers.find(row=>row.id===input.id);
      const appointment=customer?.appointments.find(row=>row.type===input.type && row.date===input.date &&
        row.time===input.time && (row.id ?? '')===(input.appointmentId ?? ''));
      if (!appointment) throw fail('This appointment has already changed. Refresh and try again.',409);
      customer.appointments=customer.appointments.filter(row=>row!==appointment);
      (customer.cancelledAppointments ??= []).push({...appointment,cancelledAt:new Date().toISOString()});
      break;
    }
    case 'archive-customer':
    case 'restore-customer': {
      const customer=next.customers.find(row=>row.id===input.id);
      if (!customer) throw fail('Customer not found.',404);
      if (input.action==='archive-customer') customer.archivedAt ??= new Date().toISOString();
      else delete customer.archivedAt;
      break;
    }
    case 'confirm': {
      const appointment=next.customers.find(row=>row.id===input.id)?.appointments.find(row=>row.type===input.type);
      if (!appointment) throw fail('Appointment not found.',404);
      appointment.confirmedAt ??= new Date().toISOString();
      break;
    }
    case 'unblock':
      next.blocks=next.blocks.filter(row=>row.id!==input.id);
      break;
    case 'reassign': {
      const customer=next.customers.find(row=>row.id===input.id);
      if (!customer) throw fail('Customer not found.',404);
      reassign(customer,input.type,input.consultant,next);
      break;
    }
    default: throw fail('Unknown action.');
  }
  commit(next);
  return {saved:true};
}
