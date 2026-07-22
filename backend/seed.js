require('dotenv').config();
const bcrypt = require('bcryptjs');
const { query, run } = require('./db');
const crypto = require('crypto');

async function seed() {
  console.log('🌱 Seeding database...');

  const admins = await query('SELECT id FROM users WHERE role = "admin"');
  if (!admins.length) {
    await run(
      'INSERT INTO users (id,name,email,password_hash,role,approved) VALUES (?,?,?,?,?,?)',
      [crypto.randomUUID(),'System Admin','admin@docbook.com',bcrypt.hashSync('Admin@123',10),'admin',1]
    );
    console.log('✅ Admin → admin@docbook.com / Admin@123');
  }

  const doctors = [
    { name:'Dr. Sarah Mitchell', specialty:'Cardiology', email:'sarah.mitchell@docbook.com', phone:'+977-9801110001' },
    { name:'Dr. James Okafor', specialty:'Dermatology', email:'james.okafor@docbook.com', phone:'+977-9801110002' },
    { name:'Dr. Priya Sharma', specialty:'Pediatrics', email:'priya.sharma@docbook.com', phone:'+977-9801110003' },
    { name:'Dr. Daniel Lee', specialty:'Orthopedics', email:'daniel.lee@docbook.com', phone:'+977-9801110004' },
    { name:'Dr. Maria Gonzalez', specialty:'General Physician', email:'maria.gonzalez@docbook.com', phone:'+977-9801110005' },
    { name:'Dr. Rajesh Thapa', specialty:'Neurology', email:'rajesh.thapa@docbook.com', phone:'+977-9801110006' },
    { name:'Dr. Emily Chen', specialty:'ENT', email:'emily.chen@docbook.com', phone:'+977-9801110007' },
    { name:'Dr. Ahmed Hassan', specialty:'Psychiatry', email:'ahmed.hassan@docbook.com', phone:'+977-9801110008' },
  ];

  for (const d of doctors) {
    const existing = await query('SELECT id FROM users WHERE email = ?', [d.email]);
    if (existing.length) continue;
    const id = crypto.randomUUID();
    await run(
      'INSERT INTO users (id,name,email,password_hash,role,specialty,phone,approved) VALUES (?,?,?,?,?,?,?,?)',
      [id, d.name, d.email, bcrypt.hashSync('Doctor@123',10), 'doctor', d.specialty, d.phone || null, 1]
    );
    for (let dow = 1; dow <= 5; dow++) {
      await run(
        'INSERT INTO availability (id,doctor_id,day_of_week,start_time,end_time,slot_minutes) VALUES (?,?,?,?,?,?)',
        [crypto.randomUUID(), id, dow, '09:00:00', '17:00:00', 30]
      );
    }
    console.log('✅ Doctor →', d.email, '/ Doctor@123');
  }

  console.log('\n✅ Seed complete!');
  process.exit(0);
}

seed().catch(err => { console.error('❌ Seed failed:', err.message); process.exit(1); });