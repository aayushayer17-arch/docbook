const mysql = require('mysql2/promise');
const path = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '.env') });


const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || 'Root@1234',
  database: process.env.DB_NAME || 'docbook',
  port: process.env.DB_PORT || 3306,
  waitForConnections: true,
  connectionLimit: 20,
queueLimit: 0,
  dateStrings: true, // return DATE/DATETIME/TIMESTAMP columns as plain 'YYYY-MM-DD[ HH:MM:SS]' strings, not JS Date objects, to avoid timezone-shift bugs
});

async function query(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

async function run(sql, params = []) {
  const [result] = await pool.execute(sql, params);
  return result;
}

async function testConnection() {
  try {
    const conn = await pool.getConnection();
    console.log('✅ MySQL connected successfully!');
    conn.release();
  } catch (err) {
    console.error('❌ MySQL connection failed:', err.message);
    process.exit(1);
  }
}

module.exports = { query, run, pool, testConnection };