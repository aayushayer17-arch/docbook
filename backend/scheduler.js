const db = require('./db');
const crypto = require('crypto');

function uid() { return crypto.randomUUID(); }

function toMinutes(hhmm) {
  const str = String(hhmm).substring(0, 5);
  const [h, m] = str.split(':').map(Number);
  return h * 60 + m;
}

function toHHMM(mins) {
  return `${Math.floor(mins / 60).toString().padStart(2, '0')}:${(mins % 60).toString().padStart(2, '0')}`;
}

function localDateString(date = new Date()) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isPastSlot(date, time) {
  const now = new Date();
  const requested = new Date(`${date}T${time}:00`);
  return isNaN(requested.getTime()) || requested < now;
}

/**
 * Priority queue score: urgent patients get a large boost,
 * then FIFO based on time already waiting.
 */
function computePriorityScore(entry) {
  const created = new Date(entry.created_at).getTime();
  const minutesWaiting = Math.max(0, (Date.now() - created) / 60000);
  const urgentBoost = entry.urgent ? 10000 : 0;
  return urgentBoost + minutesWaiting;
}

function sortByPriority(entries) {
  return [...entries].sort((a, b) => {
    const scoreDiff = computePriorityScore(b) - computePriorityScore(a);
    if (scoreDiff !== 0) return scoreDiff;
    return new Date(a.created_at) - new Date(b.created_at);
  });
}

async function generateSlots(doctorId, date, excludeAppointmentId = null) {
  const dow = new Date(date + 'T00:00:00').getDay();
  const today = localDateString();
  if (date < today) return [];
  const windows = await db.query(
    'SELECT * FROM availability WHERE doctor_id = ? AND day_of_week = ?',
    [doctorId, dow]
  );
  if (!windows.length) return [];

  const params = [doctorId, date];
  let bookedSql = 'SELECT time FROM appointments WHERE doctor_id = ? AND date = ? AND status NOT IN ("cancelled","rejected","completed")';
  if (excludeAppointmentId) {
    bookedSql += ' AND id != ?';
    params.push(excludeAppointmentId);
  }
  const booked = await db.query(bookedSql, params);
  const bookedTimes = booked.map(b => String(b.time).substring(0, 5));

  const slots = [];
  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  for (const win of windows) {
    const start = toMinutes(win.start_time);
    const end = toMinutes(win.end_time);
    const step = win.slot_minutes || 30;
    for (let t = start; t + step <= end; t += step) {
      const time = toHHMM(t);
      if (date === today && t < nowMinutes) continue;
      slots.push({ time, durationMinutes: step, status: bookedTimes.includes(time) ? 'booked' : 'free' });
    }
  }
  return slots.sort((a, b) => toMinutes(a.time) - toMinutes(b.time));
}

async function findNearestAvailable(doctorId, fromDate, maxDays = 14) {
  const start = new Date(fromDate + 'T00:00:00');
  for (let i = 0; i <= maxDays; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    const dateStr = d.toISOString().slice(0, 10);
    const slots = (await generateSlots(doctorId, dateStr)).filter(s => s.status === 'free');
    if (slots.length) return { date: dateStr, slot: slots[0] };
  }
  return null;
}

async function findNearestAvailableForReassignment(doctorId, fromDate, excludeTime, appointmentId, maxDays = 14) {
  const start = new Date(fromDate + 'T00:00:00');
  for (let i = 0; i <= maxDays; i++) {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    const dateStr = d.toISOString().slice(0, 10);
    const slots = (await generateSlots(doctorId, dateStr, appointmentId))
      .filter(s => s.status === 'free' && s.time !== excludeTime);
    if (slots.length) return { date: dateStr, slot: slots[0] };
  }
  return null;
}

async function getQueueForSlot(doctorId, date, time) {
  const entries = await db.query(
    'SELECT w.*, p.name as patient_name FROM waitlist w JOIN users p ON w.patient_id = p.id WHERE w.doctor_id = ? AND w.date = ? AND w.time = ?',
    [doctorId, date, time]
  );
  return sortByPriority(entries);
}

async function getQueuePosition(waitlistEntryId) {
  const entries = await db.query('SELECT * FROM waitlist WHERE id = ?', [waitlistEntryId]);
  if (!entries.length) return null;

  const entry = entries[0];
  const queue = await getQueueForSlot(entry.doctor_id, entry.date, entry.time);
  const position = queue.findIndex(e => e.id === waitlistEntryId) + 1;
  const totalInQueue = queue.length;
  const avgDuration = 30;
  const estimatedWaitMinutes = Math.max(0, (position - 1) * avgDuration);

  return {
    position,
    totalInQueue,
    estimatedWaitMinutes,
    priorityScore: Math.round(computePriorityScore(entry)),
    isUrgent: !!entry.urgent,
    aheadOfYou: queue.slice(0, position - 1).map(e => ({
      patientName: e.patient_name || 'Patient',
      urgent: !!e.urgent,
      waitingSince: e.created_at
    }))
  };
}

async function enrichWaitlistEntry(entry) {
  const queueInfo = await getQueuePosition(entry.id);
  return {
    ...entry,
    queuePosition: queueInfo?.position || 1,
    totalInQueue: queueInfo?.totalInQueue || 1,
    estimatedWaitMinutes: queueInfo?.estimatedWaitMinutes || 0,
    priorityScore: queueInfo?.priorityScore || 0
  };
}

async function requestBooking({ patientId, doctorId, date, time, reason, urgent }) {
  if (!date || !time) return { ok: false, error: 'Date and time are required.' };
  if (isPastSlot(date, time)) {
    return { ok: false, error: 'Cannot book a slot in the past. Please choose a future appointment time.' };
  }

  const slots = await generateSlots(doctorId, date);
  const target = slots.find(s => s.time === time);
  if (!target) return { ok: false, error: 'Requested time is outside doctor availability or already in the past.' };

  if (target.status === 'free') {
    const id = uid();
    try {
      await db.run(
        'INSERT INTO appointments (id,patient_id,doctor_id,date,time,duration_minutes,reason,urgent,status) VALUES (?,?,?,?,?,?,?,?,?)',
        [id, patientId, doctorId, date, time, target.durationMinutes, reason || '', urgent ? 1 : 0, 'confirmed']
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        return { ok: false, error: 'This slot was just booked by someone else. Please pick another time.' };
      }
      throw err;
    }
    const appts = await db.query('SELECT * FROM appointments WHERE id = ?', [id]);
    return { ok: true, type: 'confirmed', appointment: appts[0] };
  }

  if (urgent && target.status === 'booked') {
    const existingAppointments = await db.query(
      'SELECT * FROM appointments WHERE doctor_id = ? AND date = ? AND time = ? AND status NOT IN ("cancelled","rejected","completed")',
      [doctorId, date, time]
    );
    const existing = existingAppointments[0];
    if (existing) {
      if (existing.urgent) {
        return { ok: false, error: 'This slot is currently held by another urgent appointment and cannot be moved. Please choose a different time.' };
      }
      const alternative = await findNearestAvailableForReassignment(doctorId, date, time, existing.id);
      if (!alternative) {
        return { ok: false, error: 'Unable to move the existing appointment to another slot. Please choose a different time.' };
      }

      await db.run('UPDATE appointments SET date = ?, time = ? WHERE id = ?', [alternative.date, alternative.slot.time, existing.id]);

      const id = uid();
      try {
        await db.run(
          'INSERT INTO appointments (id,patient_id,doctor_id,date,time,duration_minutes,reason,urgent,status) VALUES (?,?,?,?,?,?,?,?,?)',
          [id, patientId, doctorId, date, time, target.durationMinutes, reason || '', urgent ? 1 : 0, 'confirmed']
        );
      } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') {
          return { ok: false, error: 'This slot was just booked by someone else. Please pick another time.' };
        }
        throw err;
      }

      const moved = await db.query('SELECT * FROM appointments WHERE id = ?', [existing.id]);
      const appts = await db.query('SELECT * FROM appointments WHERE id = ?', [id]);
      return {
        ok: true,
        type: 'urgent_reassigned',
        appointment: appts[0],
        movedAppointment: moved[0],
        originalAppointment: existing,
        alternative
      };
    }
  }

  const id = uid();
  await db.run(
    'INSERT INTO waitlist (id,patient_id,doctor_id,date,time,reason,urgent) VALUES (?,?,?,?,?,?,?)',
    [id, patientId, doctorId, date, time, reason || '', urgent ? 1 : 0]
  );
  const entries = await db.query('SELECT * FROM waitlist WHERE id = ?', [id]);
  const enriched = await enrichWaitlistEntry(entries[0]);
  const alt = await findNearestAvailable(doctorId, date);

  return {
    ok: true,
    type: 'waitlisted',
    waitlistEntry: enriched,
    queueInfo: {
      position: enriched.queuePosition,
      totalInQueue: enriched.totalInQueue,
      estimatedWaitMinutes: enriched.estimatedWaitMinutes,
      algorithm: 'Priority Queue: urgent patients first, then first-come-first-served (FIFO)'
    },
    suggestion: alt
  };
}

async function promoteFromWaitlist(doctorId, date, time) {
  const queue = await getQueueForSlot(doctorId, date, time);
  if (!queue.length) return null;
  const winner = queue[0];

  const id = uid();
  await db.run(
    'INSERT INTO appointments (id,patient_id,doctor_id,date,time,duration_minutes,reason,urgent,status,promoted_from_waitlist) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [id, winner.patient_id, doctorId, date, time, 30, winner.reason, winner.urgent, 'confirmed', 1]
  );
  await db.run('DELETE FROM waitlist WHERE id = ?', [winner.id]);

  await db.run(
    'INSERT INTO notifications (id,user_id,message) VALUES (?,?,?)',
    [uid(), winner.patient_id, `A slot opened! You've been auto-booked for ${date} at ${String(time).substring(0, 5)} (promoted from priority queue).`]
  );

  const appts = await db.query('SELECT * FROM appointments WHERE id = ?', [id]);
  return appts[0];
}

async function getDoctorWaitlistQueue(doctorId) {
  const entries = await db.query(
    `SELECT w.*, p.name as patient_name FROM waitlist w
     JOIN users p ON w.patient_id = p.id
     WHERE w.doctor_id = ?
     ORDER BY w.date ASC, w.time ASC`,
    [doctorId]
  );

  const grouped = {};
  for (const e of entries) {
    const key = `${e.date}|${e.time}`;
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(e);
  }

  const queues = [];
  for (const [key, group] of Object.entries(grouped)) {
    const sorted = sortByPriority(group);
    const [date, time] = key.split('|');
    queues.push({
      date,
      time: String(time).substring(0, 5),
      totalWaiting: sorted.length,
      entries: sorted.map((e, i) => ({
        id: e.id,
        position: i + 1,
        patientName: e.patient_name,
        reason: e.reason,
        urgent: !!e.urgent,
        priorityScore: Math.round(computePriorityScore(e)),
        waitingSince: e.created_at
      }))
    });
  }

  queues.sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    return d !== 0 ? d : a.time.localeCompare(b.time);
  });

  return queues;
}

module.exports = {
  generateSlots,
  findNearestAvailable,
  requestBooking,
  promoteFromWaitlist,
  computePriorityScore,
  getQueuePosition,
  enrichWaitlistEntry,
  getDoctorWaitlistQueue,
  getQueueForSlot,
  sortByPriority
};
