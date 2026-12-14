// Creates (or resets) a demo account with sample lists and a mix of done and
// open items, for judges and reviewers.
//
//   npm run seed
//   SEED_EMAIL=judge@example.com SEED_PASSWORD='something-long' npm run seed
require('dotenv').config({ quiet: true });
const bcrypt = require('bcryptjs');
const { createPool, migrate } = require('../src/db');

const email = (process.env.SEED_EMAIL || 'demo@example.com').trim().toLowerCase();
const password = process.env.SEED_PASSWORD || 'demo-password-123';

function isoDate(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

const LISTS = [
  {
    name: 'Groceries',
    items: [
      ['Milk', true],
      ['Eggs', true],
      ['Bread', false],
      ['Tomatoes', false],
      ['Coffee beans', false],
    ],
  },
  {
    name: 'Hackathon prep',
    items: [
      ['Set up the repo', true],
      ['Deploy to Render', true],
      ['Write the README', false, isoDate(1)],
      ['Record demo video', false, isoDate(-1)],
      ['Submit the live URL', false, isoDate(3)],
    ],
  },
  {
    name: 'Weekend',
    items: [
      ['Call grandma', false],
      ['Laundry', true],
    ],
  },
];

async function main() {
  const pool = createPool();
  await migrate(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM users WHERE email = $1', [email]);
    const hash = await bcrypt.hash(password, 12);
    const {
      rows: [user],
    } = await client.query('INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [email, hash]);
    for (const list of LISTS) {
      const {
        rows: [l],
      } = await client.query('INSERT INTO lists (user_id, name) VALUES ($1, $2) RETURNING id', [user.id, list.name]);
      for (const [text, done, due] of list.items) {
        await client.query('INSERT INTO items (list_id, text, done, due_date) VALUES ($1, $2, $3, $4)', [
          l.id,
          text,
          done,
          due || null,
        ]);
      }
    }
    await client.query('COMMIT');
    console.log(`Seeded demo account: ${email} (password: ${password === 'demo-password-123' ? password : 'from SEED_PASSWORD'})`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
