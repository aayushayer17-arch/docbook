const nodemailer = require('nodemailer');
const path = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '.env') });


const emailUser = process.env.EMAIL_USER;
const emailPass = process.env.EMAIL_PASS;
const emailHost = process.env.EMAIL_HOST;
const emailPort = Number(process.env.EMAIL_PORT) || 587;
const emailSecure = process.env.EMAIL_SECURE === 'true';

let transporter = null;
if (emailUser && emailPass) {
  const transportConfig = emailHost
    ? {
        host: emailHost,
        port: emailPort,
        secure: emailSecure,
        auth: { user: emailUser, pass: emailPass },
      }
    : {
        service: 'gmail',
        auth: { user: emailUser, pass: emailPass },
      };

  transporter = nodemailer.createTransport(transportConfig);
}

async function sendMail({ to, subject, html }) {
  if (!transporter) {
    console.log('📧 Mail skipped: Email transport is not configured.');
    return;
  }

  try {
    await transporter.sendMail({
      from: `"DocBook 🏥" <${emailUser}>`,
      to,
      subject,
      html,
    });
    console.log('📧 Email sent to', to);
  } catch (err) {
    console.error('Email error (non-fatal):', err.message);
  }
}

const templates = {
  appointmentBooked: (patientName, doctorName, date, time) => ({
    subject: 'Appointment Requested — DocBook',
    html: `<div style="font-family:Arial;padding:20px;max-width:500px;">
      <h2 style="color:#0F6B5C;">Appointment Requested</h2>
      <p>Hi <strong>${patientName}</strong>,</p>
      <p>Your appointment with <strong>Dr. ${doctorName}</strong> on 
      <strong>${date}</strong> at <strong>${time}</strong> is 
      <span style="color:orange;font-weight:bold;">pending confirmation</span>.</p>
      <p>You'll receive another email once the doctor confirms.</p>
      <p style="color:#888;font-size:12px;">— DocBook Team</p></div>`
  }),
  appointmentConfirmed: (patientName, doctorName, date, time) => ({
    subject: '✅ Appointment Confirmed — DocBook',
    html: `<div style="font-family:Arial;padding:20px;max-width:500px;">
      <h2 style="color:#0F6B5C;">Appointment Confirmed!</h2>
      <p>Hi <strong>${patientName}</strong>,</p>
      <p>Your appointment with <strong>Dr. ${doctorName}</strong> on 
      <strong>${date}</strong> at <strong>${time}</strong> is 
      <span style="color:green;font-weight:bold;">confirmed</span>.</p>
      <p style="color:#888;font-size:12px;">— DocBook Team</p></div>`
  }),
  appointmentCancelled: (patientName, date, time) => ({
    subject: 'Appointment Cancelled — DocBook',
    html: `<div style="font-family:Arial;padding:20px;max-width:500px;">
      <h2 style="color:#BD4338;">Appointment Cancelled</h2>
      <p>Hi <strong>${patientName}</strong>,</p>
      <p>Your appointment on <strong>${date}</strong> at <strong>${time}</strong> 
      has been <span style="color:red;">cancelled</span>.</p>
      <p style="color:#888;font-size:12px;">— DocBook Team</p></div>`
  }),
  appointmentEmergencyRescheduled: (patientName, doctorName, originalDate, originalTime, newDate, newTime) => ({
    subject: 'Appointment rescheduled due to emergency — DocBook',
    html: `<div style="font-family:Arial;padding:20px;max-width:500px;">
      <h2 style="color:#0F6B5C;">Appointment Rescheduled</h2>
      <p>Hi <strong>${patientName}</strong>,</p>
      <p>Your appointment with <strong>Dr. ${doctorName}</strong> originally scheduled for 
      <strong>${originalDate}</strong> at <strong>${originalTime}</strong> has been moved to 
      <strong>${newDate}</strong> at <strong>${newTime}</strong> due to an emergency case arriving.
      We apologize for the inconvenience and appreciate your understanding.</p>
      <p>If this new time does not work, please reschedule from your dashboard.</p>
      <p style="color:#888;font-size:12px;">— DocBook Team</p></div>`
  }),
  waitlistPromoted: (patientName, doctorName, date, time) => ({
    subject: '🎉 You got a slot! — DocBook',
    html: `<div style="font-family:Arial;padding:20px;max-width:500px;">
      <h2 style="color:#0F6B5C;">Great News!</h2>
      <p>Hi <strong>${patientName}</strong>,</p>
      <p>A slot opened up! You've been automatically booked with 
      <strong>Dr. ${doctorName}</strong> on <strong>${date}</strong> 
      at <strong>${time}</strong>.</p>
      <p style="color:#888;font-size:12px;">— DocBook Team</p></div>`
  }),
  passwordReset: (name, resetLink) => ({
    subject: 'Password Reset — DocBook',
    html: `<div style="font-family:Arial;padding:20px;max-width:500px;">
      <h2 style="color:#0F6B5C;">Reset Your Password</h2>
      <p>Hi <strong>${name}</strong>,</p>
      <p>Click the button below to reset your password. 
      This link expires in <strong>1 hour</strong>.</p>
      <a href="${resetLink}" style="display:inline-block;background:#0F6B5C;
      color:white;padding:12px 24px;border-radius:8px;
      text-decoration:none;margin:16px 0;">Reset Password</a>
      <p style="color:#888;font-size:12px;">— DocBook Team</p></div>`
  }),
};

module.exports = { sendMail, templates }; 