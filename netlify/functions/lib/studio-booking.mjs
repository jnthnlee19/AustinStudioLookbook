export const staff = ['Jonathan', 'Juan'];
export const steps = ['discovery', 'selection', 'final'];
export const names = { discovery: 'Virtual Discovery', selection: 'Virtual Selection', final: 'In-Person Final' };
export const times = { discovery: [660,750,840,930,1020], selection: [600,900], final: [600,900] };
export const duration = { discovery:30, selection:150, final:150 };
export const addDays = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0,10);
export const weekday = date => ![0,6].includes(new Date(date + 'T00:00:00Z').getUTCDay());
export const dateValid = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) && addDays(date,0) === date;
export function studioNow(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA',{
    timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  }).formatToParts(now).map(({type,value}) => [type,value]));
  return {date:`${parts.year}-${parts.month}-${parts.day}`,minute:Number(parts.hour)*60+Number(parts.minute)};
}
export const bookings = state => state.customers.flatMap(customer => customer.appointments.map(row => ({...row,customer:customer.id,customerName:customer.name,community:customer.community,address:customer.address,plan:customer.plan})));

export function slotCapacity(time) {
  return time === 600 || times.discovery.includes(time) ? 1 : 2;
}

export function available(candidate, records, blocks) {
  const {date,time,type,consultant} = candidate;
  if (!weekday(date) || blocks.some(block => block.date === date && (block.consultant === 'Studio' || block.consultant === consultant))) return false;
  const day = records.filter(row => row.date === date);
  if (day.some(row => row.consultant === consultant &&
    time < row.time + duration[row.type] && row.time < time + duration[type])) return false;
  if (type === 'discovery' && day.some(row => row.type === 'discovery' && row.time === time)) return false;
  const blockedSlots = blocks.filter(block => block.date === date && block.time === time).length;
  if (day.filter(row => row.time === time).length >= slotCapacity(time) - blockedSlots) return false;
  if (type !== 'discovery') return true;
  return time < 840 || !day.some(row => row.type === 'discovery' && row.time >= 840 && row.consultant !== consultant);
}

function slots(type, after, customer, state, records, now, lockedConsultant) {
  const found = [];
  const start = after ? addDays(after,1) : customer.issued;
  const deadline = addDays(customer.issued,20);
  for (let date = start > now.date ? start : now.date; date <= deadline; date = addDays(date,1)) {
    if (!weekday(date)) continue;
    for (const time of times[type]) {
      if (date === now.date && time <= now.minute) continue;
      for (const consultant of lockedConsultant ? [lockedConsultant] : staff) {
        const candidate = {type,date,time,consultant};
        if (available(candidate,records,state.blocks)) found.push(candidate);
      }
    }
  }
  return found;
}

export const nextType = customer => steps.find(type => !customer.appointments.some(row => row.type === type));

export function appointmentFits(customer, candidate) {
  const index = steps.indexOf(candidate.type);
  return customer.appointments.every(row => {
    const other = steps.indexOf(row.type);
    if (other === index) return false;
    if (other < index ? row.date >= candidate.date : row.date <= candidate.date) return false;
    return index === 0 || other === 0 || row.consultant === candidate.consultant;
  });
}

export function nextOptions(customer, state, now = studioNow()) {
  const type = nextType(customer);
  if (!type) return [];
  const records = bookings(state);
  const existing = name => customer.appointments.find(row => row.type === name);
  const candidates = slots(type, null, customer, state, records, now)
    .filter(candidate => appointmentFits(customer,candidate));
  const feasible = candidates.filter(candidate => {
    if (type === 'final') return true;
    const selections = type === 'selection' ? [candidate] : existing('selection') ? [existing('selection')] :
      slots('selection',candidate.date,customer,state,records,now)
        .filter(selection => appointmentFits({...customer,appointments:[...customer.appointments,candidate]},selection));
    return selections.some(selection => existing('final') ||
      slots('final',selection.date,customer,state,records,now,selection.consultant).length);
  });
  const groups = new Map();
  const count = person => records.filter(row => row.consultant === person).length;
  for (const candidate of feasible) {
    const id = `${candidate.date}:${candidate.time}`;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(candidate);
  }
  return [...groups.values()].map(group => {
    const discovery = existing('discovery')?.consultant;
    group.sort((a,b) => Number(b.consultant === discovery) - Number(a.consultant === discovery)
      || count(a.consultant) - count(b.consultant)
      || staff.indexOf(a.consultant) - staff.indexOf(b.consultant));
    return { ...group[0], choices:group.map(row => row.consultant) };
  });
}

export function reassign(customer, type, to, state) {
  if (!staff.includes(to) || !customer.appointments.some(row => row.type === type)) throw Error('Choose a valid appointment and consultant.');
  const types = type === 'discovery' ? ['discovery'] : ['selection','final'];
  const affected = customer.appointments.filter(row => types.includes(row.type)).map(row => ({...row,consultant:to,confirmedAt:row.consultant === to ? row.confirmedAt : undefined}));
  const other = bookings(state).filter(row => row.customer !== customer.id || !types.includes(row.type));
  for (const row of affected) {
    if (!available(row,other,state.blocks)) throw Error(`${to} is unavailable on ${row.date}. No assignments changed.`);
    other.push(row);
  }
  if (type === 'selection' && customer.token && !customer.appointments.some(row => row.type === 'final')) {
    const selection = affected[0];
    if (!slots('final',selection.date,customer,state,other,studioNow(),to).length) throw Error(`${to} has no remaining Final slot before the deadline.`);
  }
  customer.appointments = customer.appointments.map(row => affected.find(item => item.type === row.type) || row);
}

export function calendarDay(state,date) {
  const records=bookings(state);
  const day=records.filter(row => row.date===date);
  const regularTimes = [...times.discovery,...times.selection];
  return [...new Set([...regularTimes,...day.map(row=>row.time)])].sort((a,b)=>a-b).map(time => {
    const type=times.discovery.includes(time)?'discovery':'selection';
    const reserved=day.filter(row=>row.time===time);
    const reservedSlots = reserved.map(row => ({...row,status:row.confirmedAt ? 'confirmed' : 'requested'}));
    if (!regularTimes.includes(time)) return {time,type,slots:reservedSlots};
    const capacity = slotCapacity(time);
    const blocked = state.blocks.filter(block => block.date === date && block.time === time);
    const openStaff = staff.filter(consultant => available({date,time,type,consultant},records,state.blocks));
    const remaining = Math.max(0,capacity - reserved.length - blocked.length);
    return {time,type,slots:[
      ...reservedSlots,
      ...Array.from({length:remaining},(_,i) => ({status:i < openStaff.length ? 'open' : 'unavailable'})),
      ...blocked.map(block => ({status:'blocked',blockId:block.id}))
    ]};
  });
}
