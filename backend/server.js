require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const path = require('path');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const db = require('./db');
const scheduler = require('./scheduler');
const recommender = require('./recommender');
const { signToken, authRequired, requireRole } = require('./auth');
const { sendMail, templates } = require('./mailer');
const validator = require('validator');
const app = express();
const PORT = process.env.PORT || 4000;

// Security middleware
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json());

// Rate limiter on login
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Too many login attempts. Please wait 15 minutes.' }
});
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Too many requests. Please wait 15 minutes.' }
});

function uid() { return crypto.randomUUID(); }

function publicUser(u) {
  if (!u) return null;
  const { password_hash, ...rest } = u;
  return { ...rest, createdAt: u.created_at };
}

function attachNames(appt) {
  return {
    ...appt,
    doctorId: appt.doctor_id,
    patientId: appt.patient_id,
    patientName: appt.patient_name || 'Unknown',
    doctorName: appt.doctor_name || 'Unknown',
    doctorSpecialty: appt.specialty || '',
    durationMinutes: appt.duration_minutes
  };
}

// ─── AUTH ────────────────────────────────────────────
app.post('/api/auth/register', authLimiter, async (req, res) => {
  try {
    const { name, email, password, role, specialty, phone } = req.body || {};
    if (!name || !email || !password || !role)
      return res.status(400).json({ error: 'Name, email, password and role are required.' });
    if (!['patient', 'doctor'].includes(role))
      return res.status(400).json({ error: 'Role must be patient or doctor.' });
if (!validator.isEmail(email))
  return res.status(400).json({ error: 'Please enter a valid email address.' });
if (password.length < 8)
  return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    const existing = await db.query('SELECT id FROM users WHERE email = ?', [email]);
    if (existing.length)
      return res.status(409).json({ error: 'An account with this email already exists.' });

    const id = uid();
const hash = await bcrypt.hash(password, 10);
const approved = role === 'patient' ? 1 : 0;

try {
  await db.run(
    'INSERT INTO users (id,name,email,password_hash,role,specialty,phone,approved) VALUES (?,?,?,?,?,?,?,?)',
    [id, name, email, hash, role, specialty || null, phone || null, approved]
  );
} catch (err) {
  if (err.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }
  throw err;
}

    if (role === 'doctor') {
      for (let dow = 1; dow <= 5; dow++) {
        await db.run(
          'INSERT INTO availability (id,doctor_id,day_of_week,start_time,end_time,slot_minutes) VALUES (?,?,?,?,?,?)',
          [uid(), id, dow, '09:00:00', '17:00:00', 30]
        );
      }
    }

    const users = await db.query('SELECT * FROM users WHERE id = ?', [id]);
    const user = users[0];
    if (role === 'patient') {
      const token = signToken(user);
      return res.json({ token, user: publicUser(user) });
    }
    res.json({ ok: true, message: 'Account created. Awaiting admin approval.' });
  } catch (err) {
    res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
});
  }
});

app.post('/api/auth/login', loginLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const users = await db.query('SELECT * FROM users WHERE email = ?', [email || '']);
    const user = users[0];
    if (!user || !(await bcrypt.compare(password || '', user.password_hash)))
      return res.status(401).json({ error: 'Invalid email or password.' });
    if (user.role === 'doctor' && !user.approved)
      return res.status(403).json({ error: 'Your account is pending admin approval.' });
    const token = signToken(user);
    res.json({ token, user: publicUser(user) });
  } catch (err) {
    res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
});
  }
});

app.get('/api/auth/me', authRequired, async (req, res) => {
  const users = await db.query('SELECT * FROM users WHERE id = ?', [req.user.id]);
  res.json({ user: publicUser(users[0]) });
});

// Forgot password
app.post('/api/auth/forgot-password', authLimiter,async (req, res) => {
  try {
    const { email } = req.body || {};
    const users = await db.query('SELECT * FROM users WHERE email = ?', [email || '']);
    if (!users.length) return res.json({ ok: true, message: 'If that account exists, a reset link has been sent.' });
    const user = users[0];
    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 3600000);
    await db.run(
      'INSERT INTO password_resets (id,user_id,token,expires_at) VALUES (?,?,?,?)',
      [uid(), user.id, token, expires]
    );
    const resetLink = `http://localhost:${PORT}/password-reset.html?token=${token}`;
    console.log(`🔐 Password reset link for ${email}: ${resetLink}`);
    const tmpl = templates.passwordReset(user.name, resetLink);
    await sendMail({ to: email, ...tmpl });
   res.json({ ok: true, message: 'Reset link sent to your email.' });
  } catch (err) {
    res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
});
  }
});

// Reset password
app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { token, newPassword, password } = req.body || {};
    const finalPassword = newPassword || password;
    if (!token || !finalPassword) {
      return res.status(400).json({ error: 'Token and new password are required.' });
    }
    const resets = await db.query(
      'SELECT * FROM password_resets WHERE token = ? AND used = 0 AND expires_at > NOW()',
      [token]
    );
    if (!resets.length)
      return res.status(400).json({ error: 'Invalid or expired reset link.' });
   const hash = await bcrypt.hash(finalPassword, 10);
    await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [hash, resets[0].user_id]);
    await db.run('UPDATE password_resets SET used = 1 WHERE id = ?', [resets[0].id]);
    res.json({ ok: true, message: 'Password updated. You can now log in.' });
  } catch (err) {
    res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
});
  }
});

// ─── DOCTORS ────────────────────────────────────────
app.get('/api/symptoms/common', (req, res) => {
  res.json({ symptoms: recommender.COMMON_SYMPTOMS });
});

app.post('/api/doctors/recommend', authRequired, requireRole('patient'), async (req, res) => {
  try {
    const { symptoms, urgent } = req.body || {};
    if (!symptoms || !String(symptoms).trim())
      return res.status(400).json({ error: 'Please describe your symptoms or health concern.' });
    const result = await recommender.recommendDoctors(String(symptoms).trim(), { urgent: !!urgent });
    res.json(result);
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.get('/api/doctors', async (req, res) => {
  try {
    const { specialty, q, availableWithinDays } = req.query;
    let sql = 'SELECT * FROM users WHERE role = "doctor" AND approved = 1';
    const params = [];
    if (specialty) { sql += ' AND specialty = ?'; params.push(specialty); }
    if (q) { sql += ' AND (name LIKE ? OR specialty LIKE ?)'; params.push(`%${q}%`, `%${q}%`); }
    const doctors = await db.query(sql, params);
    let result = doctors.map(publicUser);

    const days = Number(availableWithinDays);
    if (availableWithinDays && Number.isInteger(days) && days > 0) {
      const today = new Date().toISOString().slice(0, 10);
      const filtered = [];
      for (const doctor of result) {
        const next = await scheduler.findNearestAvailable(doctor.id, today, days);
        if (next) filtered.push({ ...doctor, nextAvailable: next });
      }
      result = filtered;
    }

    res.json({ doctors: result });
  } catch (err) { res.status(500).json({ error: 'Unable to load doctors at this time.' }); }
});

app.get('/api/doctors/:id/slots', async (req, res) => {
  try {
    const { date } = req.query;
    if (!date) return res.status(400).json({ error: 'date is required.' });
    const slots = await scheduler.generateSlots(req.params.id, date);
    res.json({ date, slots });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});
app.get('/api/doctors/:id/next-available', async (req, res) => {
  try {
    const fromDate = req.query.date || new Date().toISOString().slice(0, 10);
    const result = await scheduler.findNearestAvailable(req.params.id, fromDate);
    if (!result) return res.json({ next: null });
    const dayName = new Date(result.date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' });
    res.json({ next: { date: result.date, dayName, slot: result.slot } });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});
app.get('/api/doctors/:id/availability', async (req, res) => {
  try {
    const avail = await db.query('SELECT * FROM availability WHERE doctor_id = ?', [req.params.id]);
    res.json({ availability: avail });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.get('/api/doctors/:id/rating', async (req, res) => {
  try {
    const rows = await db.query(
      'SELECT AVG(rating) as avg_rating, COUNT(*) as total_reviews FROM reviews WHERE doctor_id = ?',
      [req.params.id]
    );
    res.json(rows[0]);
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.put('/api/doctors/me/availability', authRequired, requireRole('doctor'), async (req, res) => {
  try {
    const { availability } = req.body || {};
    if (!Array.isArray(availability))
      return res.status(400).json({ error: 'Availability must be sent as an array.' });

    const validSlots = [];
    for (const item of availability) {
      const dayOfWeek = Number(item.dayOfWeek);
      const startTime = String(item.startTime || '').trim();
      const endTime = String(item.endTime || '').trim();
      const slotMinutes = Number(item.slotMinutes);

      if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6)
        return res.status(400).json({ error: 'Each availability entry must include a valid day of week.' });
      if (!/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime))
        return res.status(400).json({ error: 'Please provide valid start and end times in HH:MM format.' });
      if (startTime >= endTime)
        return res.status(400).json({ error: 'Start time must be earlier than end time.' });
      if (![15,20,30,45,60].includes(slotMinutes))
        return res.status(400).json({ error: 'Slot duration must be one of 15, 20, 30, 45, or 60 minutes.' });

      validSlots.push({ dayOfWeek, startTime, endTime, slotMinutes });
    }

    await db.run('DELETE FROM availability WHERE doctor_id = ?', [req.user.id]);
    for (const slot of validSlots) {
      await db.run(
        'INSERT INTO availability (id,doctor_id,day_of_week,start_time,end_time,slot_minutes) VALUES (?,?,?,?,?,?)',
        [uid(), req.user.id, slot.dayOfWeek, slot.startTime, slot.endTime, slot.slotMinutes]
      );
    }

    const saved = await db.query('SELECT * FROM availability WHERE doctor_id = ?', [req.user.id]);
    res.json({ availability: saved });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Unable to save availability at this time. Please try again later.' });
  }
});

// ─── APPOINTMENTS ────────────────────────────────────
app.post('/api/appointments', authRequired, requireRole('patient'), async (req, res) => {
  try {
    const { doctorId, date, time, reason, urgent } = req.body || {};
    if (!doctorId || !date || !time)
      return res.status(400).json({ error: 'doctorId, date and time are required.' });

    const result = await scheduler.requestBooking({
      patientId: req.user.id, doctorId, date, time, reason, urgent: !!urgent
    });
    if (!result.ok) return res.status(400).json({ error: result.error });

    if (result.type === 'confirmed') {
      const patient = await db.query('SELECT name,email FROM users WHERE id = ?', [req.user.id]);
      const doctor = await db.query('SELECT name FROM users WHERE id = ?', [doctorId]);
      if (patient.length && doctor.length) {
        const tmpl = templates.appointmentConfirmed(patient[0].name, doctor[0].name, date, time);
        await sendMail({ to: patient[0].email, ...tmpl });
        await db.run(
          'INSERT INTO notifications (id,user_id,message) VALUES (?,?,?)',
          [uid(), req.user.id, `Your appointment with Dr. ${doctor[0].name} on ${date} at ${time} is confirmed.`]
        );
      }
    }

    if (result.type === 'urgent_reassigned') {
      const patient = await db.query('SELECT name,email FROM users WHERE id = ?', [req.user.id]);
      const doctor = await db.query('SELECT name FROM users WHERE id = ?', [doctorId]);
      if (patient.length && doctor.length) {
        const tmpl = templates.appointmentConfirmed(patient[0].name, doctor[0].name, date, time);
        await sendMail({ to: patient[0].email, ...tmpl });
        await db.run(
          'INSERT INTO notifications (id,user_id,message) VALUES (?,?,?)',
          [uid(), req.user.id, `Your urgent appointment with Dr. ${doctor[0].name} on ${date} at ${time} is confirmed.`]
        );
      }

      const moved = result.movedAppointment;
      const movedPatient = await db.query('SELECT name,email FROM users WHERE id = ?', [moved.patient_id]);
      const doctorName = doctor.length ? doctor[0].name : 'your doctor';
      if (movedPatient.length && doctor.length) {
        const tmpl2 = templates.appointmentEmergencyRescheduled(
          movedPatient[0].name,
          doctorName,
          result.originalAppointment.date,
          result.originalAppointment.time,
          moved.date,
          moved.time
        );
        await sendMail({ to: movedPatient[0].email, ...tmpl2 });
        await db.run(
          'INSERT INTO notifications (id,user_id,message) VALUES (?,?,?)',
          [uid(), moved.patient_id, `Your appointment with Dr. ${doctorName} has been moved to ${moved.date} at ${moved.time} due to an emergency case.`]
        );
      }
    }
    res.json(result);
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.get('/api/appointments/me', authRequired, async (req, res) => {
  try {
    let sql = `SELECT a.*, p.name as patient_name, d.name as doctor_name, d.specialty
               FROM appointments a
               JOIN users p ON a.patient_id = p.id
               JOIN users d ON a.doctor_id = d.id WHERE `;
    const params = [];
    if (req.user.role === 'patient') { sql += 'a.patient_id = ?'; params.push(req.user.id); }
    else if (req.user.role === 'doctor') { sql += 'a.doctor_id = ?'; params.push(req.user.id); }
    else { sql += '1=1'; }
    sql += ' ORDER BY a.date ASC, a.time ASC';
    const list = await db.query(sql, params);
    res.json({ appointments: list.map(attachNames) });
  } catch (err) { res.status(500).json({ error: 'Unable to load appointments. Please try again later.' }); }
});

app.put('/api/appointments/:id/reschedule', authRequired, requireRole('patient'), async (req, res) => {
  try {
    const { date, time, reason } = req.body || {};
    if (!date || !time) return res.status(400).json({ error: 'Date and time are required for rescheduling.' });

    const appts = await db.query('SELECT * FROM appointments WHERE id = ? AND patient_id = ?', [req.params.id, req.user.id]);
    if (!appts.length) return res.status(404).json({ error: 'Appointment not found.' });
    const current = appts[0];
    if (['cancelled','rejected','completed'].includes(current.status))
      return res.status(400).json({ error: 'Cannot reschedule a completed or cancelled appointment.' });

    const result = await scheduler.requestBooking({
      patientId: req.user.id,
      doctorId: current.doctor_id,
      date,
      time,
      reason: reason || current.reason,
      urgent: !!current.urgent
    });
    if (!result.ok) return res.status(400).json({ error: result.error });

    await db.run('UPDATE appointments SET status = "cancelled" WHERE id = ?', [current.id]);
    try {
      await scheduler.promoteFromWaitlist(current.doctor_id, current.date, current.time);
    } catch (promErr) {
      console.error('promoteFromWaitlist error (reschedule):', promErr);
    }

    await db.run(
      'INSERT INTO notifications (id,user_id,message) VALUES (?,?,?)',
      [uid(), req.user.id, `Your appointment has been rescheduled to ${date} at ${time}.`]
    );

    res.json({ ok: true, reschedule: result });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Unable to reschedule at this time. Please try again later.' });
  }
});

app.delete('/api/appointments/:id', authRequired, requireRole('patient'), async (req, res) => {
  try {
    const appts = await db.query('SELECT * FROM appointments WHERE id = ? AND patient_id = ?', [req.params.id, req.user.id]);
    if (!appts.length) return res.status(404).json({ error: 'Appointment not found.' });
    const appointment = appts[0];
    if (['cancelled','rejected','completed'].includes(appointment.status))
      return res.status(400).json({ error: 'Appointment cannot be cancelled.' });

    await db.run('UPDATE appointments SET status = ? WHERE id = ?', ['cancelled', appointment.id]);
    try {
      await scheduler.promoteFromWaitlist(appointment.doctor_id, appointment.date, appointment.time);
    } catch (promErr) {
      console.error('promoteFromWaitlist error (cancel):', promErr);
    }
    await db.run(
      'INSERT INTO notifications (id,user_id,message) VALUES (?,?,?)',
      [uid(), req.user.id, `Your appointment on ${appointment.date} at ${appointment.time} has been cancelled.`]
    );

    res.json({ ok: true, cancelled: appointment.id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Unable to cancel the appointment at this time. Please try again later.' });
  }
});

app.get('/api/appointments/me/waitlist', authRequired, requireRole('patient'), async (req, res) => {
  try {
    const list = await db.query(
      `SELECT w.*, d.name as doctor_name, d.specialty FROM waitlist w
       JOIN users d ON w.doctor_id = d.id WHERE w.patient_id = ?`,
      [req.user.id]
    );
    const enriched = await Promise.all(list.map(async (w) => {
      const queueInfo = await scheduler.getQueuePosition(w.id);
      const suggestion = await scheduler.findNearestAvailable(w.doctor_id, w.date);
      return attachNames({
        ...w,
        queuePosition: queueInfo?.position || 1,
        totalInQueue: queueInfo?.totalInQueue || 1,
        estimatedWaitMinutes: queueInfo?.estimatedWaitMinutes || 0,
        priorityScore: queueInfo?.priorityScore || 0,
        suggestion: suggestion ? {
          date: suggestion.date,
          time: suggestion.slot.time,
          dayName: new Date(suggestion.date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' })
        } : null
      });
    }));
    res.json({
      waitlist: enriched,
      queueAlgorithm: {
        name: 'Priority Queue (Urgent + FIFO)',
        rule: 'Urgent patients are served first. Among equal priority, earliest join time wins.',
        formula: 'priority_score = (urgent ? 10000 : 0) + minutes_waiting'
      }
    });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.get('/api/doctors/me/waitlist-queue', authRequired, requireRole('doctor'), async (req, res) => {
  try {
    const queues = await scheduler.getDoctorWaitlistQueue(req.user.id);
    res.json({ queues, totalWaiting: queues.reduce((s, q) => s + q.totalWaiting, 0) });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.put('/api/appointments/:id/status', authRequired, requireRole('doctor', 'admin'), async (req, res) => {
  try {
    const { status } = req.body || {};
    const allowed = ['confirmed', 'rejected', 'cancelled', 'completed'];
    if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid status.' });

    const appts = await db.query(
      `SELECT a.*, p.name as patient_name, p.email as patient_email,
       d.name as doctor_name FROM appointments a
       JOIN users p ON a.patient_id = p.id
       JOIN users d ON a.doctor_id = d.id WHERE a.id = ?`,
      [req.params.id]
    );
    if (!appts.length) return res.status(404).json({ error: 'Appointment not found.' });
    const appt = appts[0];

    if (req.user.role === 'doctor' && appt.doctor_id !== req.user.id)
      return res.status(403).json({ error: 'You can only manage your own appointments.' });

    await db.run('UPDATE appointments SET status = ? WHERE id = ?', [status, appt.id]);

    // Send email notification
    let tmpl = null;
    if (status === 'confirmed')
      tmpl = templates.appointmentConfirmed(appt.patient_name, appt.doctor_name, appt.date, appt.time);
    else if (status === 'cancelled' || status === 'rejected')
      tmpl = templates.appointmentCancelled(appt.patient_name, appt.date, appt.time);
    if (tmpl) await sendMail({ to: appt.patient_email, ...tmpl });

    // Promote from waitlist on cancel/reject
    let promoted = null;
    if (status === 'rejected' || status === 'cancelled') {
      try {
        promoted = await scheduler.promoteFromWaitlist(appt.doctor_id, appt.date, appt.time);
      } catch (promErr) {
        console.error('promoteFromWaitlist error (status update):', promErr);
        promoted = null;
      }
      if (promoted) {
        const promotedPatient = await db.query('SELECT name,email FROM users WHERE id = ?', [promoted.patient_id]);
        const doctor = await db.query('SELECT name FROM users WHERE id = ?', [appt.doctor_id]);
        if (promotedPatient.length && doctor.length) {
          const tmpl = templates.waitlistPromoted(promotedPatient[0].name, doctor[0].name, promoted.date, promoted.time);
          await sendMail({ to: promotedPatient[0].email, ...tmpl });
        }
      }
    }

    // Add notification
    await db.run(
      'INSERT INTO notifications (id,user_id,message) VALUES (?,?,?)',
      [uid(), appt.patient_id, `Your appointment on ${appt.date} at ${appt.time} was ${status}.`]
    );

    const updated = await db.query('SELECT * FROM appointments WHERE id = ?', [appt.id]);
    res.json({ appointment: updated[0], promoted });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.delete('/api/appointments/:id', authRequired, requireRole('patient'), async (req, res) => {
  try {
    const appts = await db.query('SELECT * FROM appointments WHERE id = ?', [req.params.id]);
    if (!appts.length) return res.status(404).json({ error: 'Appointment not found.' });
    const appt = appts[0];
    if (appt.patient_id !== req.user.id) return res.status(403).json({ error: 'Not your appointment.' });
    await db.run('UPDATE appointments SET status = "cancelled" WHERE id = ?', [appt.id]);
    let promoted = null;
    try {
      promoted = await scheduler.promoteFromWaitlist(appt.doctor_id, appt.date, appt.time);
    } catch (promErr) {
      console.error('promoteFromWaitlist error (doctor cancel):', promErr);
      promoted = null;
    }
    res.json({ ok: true, promoted });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

// ─── REVIEWS ─────────────────────────────────────────
app.post('/api/reviews', authRequired, requireRole('patient'), async (req, res) => {
  try {
    const { appointmentId, rating, comment } = req.body;
    if (!rating || rating < 1 || rating > 5)
      return res.status(400).json({ error: 'Rating must be between 1 and 5.' });
    const appts = await db.query(
      'SELECT * FROM appointments WHERE id = ? AND patient_id = ? AND status = "completed"',
      [appointmentId, req.user.id]
    );
    if (!appts.length) return res.status(400).json({ error: 'You can only review completed appointments.' });
    const existing = await db.query('SELECT id FROM reviews WHERE appointment_id = ?', [appointmentId]);
    if (existing.length) return res.status(400).json({ error: 'You already reviewed this appointment.' });
    await db.run(
      'INSERT INTO reviews (id,appointment_id,patient_id,doctor_id,rating,comment) VALUES (?,?,?,?,?,?)',
      [uid(), appointmentId, req.user.id, appts[0].doctor_id, rating, comment || '']
    );
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

// ─── NOTIFICATIONS ───────────────────────────────────
app.get('/api/notifications', authRequired, async (req, res) => {
  try {
    const list = await db.query(
      'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC',
      [req.user.id]
    );
    res.json({ notifications: list.map(n => ({ ...n, createdAt: n.created_at })) });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.put('/api/notifications/:id/read', authRequired, async (req, res) => {
  try {
    await db.run('UPDATE notifications SET is_read = 1 WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

// ─── ADMIN ───────────────────────────────────────────
app.get('/api/admin/stats', authRequired, requireRole('admin'), async (req, res) => {
  try {
    const [patients] = await db.query('SELECT COUNT(*) as c FROM users WHERE role = "patient"');
    const [doctors] = await db.query('SELECT COUNT(*) as c FROM users WHERE role = "doctor" AND approved = 1');
    const [pending_approvals] = await db.query('SELECT COUNT(*) as c FROM users WHERE role = "doctor" AND approved = 0');
    const [total] = await db.query('SELECT COUNT(*) as c FROM appointments');
    const [pending] = await db.query('SELECT COUNT(*) as c FROM appointments WHERE status = "pending"');
    const [confirmed] = await db.query('SELECT COUNT(*) as c FROM appointments WHERE status = "confirmed"');
    const [completed] = await db.query('SELECT COUNT(*) as c FROM appointments WHERE status = "completed"');
    const [cancelled] = await db.query('SELECT COUNT(*) as c FROM appointments WHERE status IN ("cancelled","rejected")');
    const [waitlisted] = await db.query('SELECT COUNT(*) as c FROM waitlist');
    res.json({
      totalPatients: patients.c, totalDoctors: doctors.c,
      pendingDoctorApprovals: pending_approvals.c,
      totalAppointments: total.c, pending: pending.c,
      confirmed: confirmed.c, completed: completed.c,
      cancelled: cancelled.c, waitlisted: waitlisted.c
    });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.get('/api/admin/users', authRequired, requireRole('admin'), async (req, res) => {
  try {
    const { role } = req.query;
    let sql = 'SELECT * FROM users WHERE role != "admin"';
    const params = [];
    if (role) { sql += ' AND role = ?'; params.push(role); }
    sql += ' ORDER BY created_at DESC';
    const users = await db.query(sql, params);
    res.json({ users: users.map(publicUser) });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.put('/api/admin/users/:id/approve', authRequired, requireRole('admin'), async (req, res) => {
  try {
    await db.run('UPDATE users SET approved = 1 WHERE id = ?', [req.params.id]);
    const users = await db.query('SELECT * FROM users WHERE id = ?', [req.params.id]);
    res.json({ user: publicUser(users[0]) });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.delete('/api/admin/users/:id', authRequired, requireRole('admin'), async (req, res) => {
  try {
    await db.run('DELETE FROM users WHERE id = ?', [req.params.id]);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

app.get('/api/admin/appointments', authRequired, requireRole('admin'), async (req, res) => {
  try {
    const list = await db.query(
      `SELECT a.*, p.name as patient_name, d.name as doctor_name, d.specialty
       FROM appointments a
       JOIN users p ON a.patient_id = p.id
       JOIN users d ON a.doctor_id = d.id
       ORDER BY a.date DESC, a.time DESC`
    );
    res.json({ appointments: list.map(attachNames) });
  } catch (err) { res.status(500).json({ 
  error: process.env.NODE_ENV === 'production' ? 'Something went wrong.' : err.message 
}); }
});

// ─── HEALTH & STATIC ─────────────────────────────────
app.get('/api/health', async (req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

app.use(express.static(path.join(__dirname, '..', 'frontend')));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, '..', 'frontend', 'index.html'));
});

// ─── START ───────────────────────────────────────────
async function start() {
  await db.testConnection();
  app.listen(PORT, () => {
    console.log(`🏥 DocBook running → http://localhost:${PORT}`);
  });
}
start();