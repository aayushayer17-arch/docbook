// smoke.js — simple smoke test for booking + cancelling an appointment
const fetch = global.fetch || require('node-fetch');
const BASE = 'http://localhost:4000';

async function fetchJson(path, opts = {}){
  const res = await fetch(BASE + path, opts);
  const text = await res.text();
  let data;
  try{ data = JSON.parse(text); } catch(e){ data = { raw: text }; }
  if(!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(data)}`);
  return data;
}

async function ensureLogin(email, password){
  try{
    const r = await fetchJson('/api/auth/login', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ email, password }) });
    return r.token;
  }catch(err){
    // try register
    console.log('Registering test user...');
    await fetchJson('/api/auth/register', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ name:'Smoke Tester', email, password, role:'patient' }) });
    const r = await fetchJson('/api/auth/login', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ email, password }) });
    return r.token;
  }
}

async function run(){
  try{
    const email = 'smoke.test@docbook.com';
    const password = 'Smoke@1234';
    const token = await ensureLogin(email,password);
    console.log('Logged in, token length:', token.length);

    const hdr = { 'Content-Type':'application/json', 'Authorization': 'Bearer ' + token };
    const docs = await fetchJson('/api/doctors', { headers: hdr });
    if(!docs.doctors || !docs.doctors.length) throw new Error('No doctors available');
    const doc = docs.doctors[0];

    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 2);
    const dateStr = tomorrow.toISOString().slice(0,10);

    console.log('Checking slots for', doc.id, 'on', dateStr);
    const slotsRes = await fetchJson(`/api/doctors/${doc.id}/slots?date=${dateStr}`, { headers: hdr });
    const free = (slotsRes.slots || []).filter(s => s.status === 'free');
    if(!free.length) throw new Error('No free slots found for smoke test — pick another date');
    const slot = free[0];
    console.log('Booking slot', slot.time);

    const book = await fetchJson('/api/appointments', { method:'POST', headers: hdr, body: JSON.stringify({ doctorId: doc.id, date: dateStr, time: slot.time }) });
    const apptId = book.appointment ? book.appointment.id : (book.appointments && book.appointments[0] && book.appointments[0].id);
    if(!apptId) throw new Error('Booking did not return appointment id: ' + JSON.stringify(book));
    console.log('Booked appointment id', apptId);

    const del = await fetchJson(`/api/appointments/${apptId}`, { method:'DELETE', headers: hdr });
    console.log('Cancelled appointment:', del);

    console.log('Smoke test completed successfully.');
  }catch(err){
    console.error('Smoke test failed:', err.message || err);
    process.exit(2);
  }
}

run();
