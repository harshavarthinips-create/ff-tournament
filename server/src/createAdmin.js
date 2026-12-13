import bcrypt from 'bcrypt'; import { pool } from './db.js';
const [email, pw] = process.argv.slice(2);
if (!email || !pw || pw.length < 12) { console.error('usage: npm run create-admin -- email password(12+ chars)'); process.exit(1); }
await pool.query('INSERT INTO admins(email,password_hash) VALUES($1,$2)', [email.toLowerCase(), await bcrypt.hash(pw, 12)]);
console.log('admin created'); process.exit(0);
