// API tests. They need a throwaway Postgres database in TEST_DATABASE_URL:
// all tables in it are dropped and recreated before the run.
process.env.NODE_ENV = 'test';
process.env.BCRYPT_ROUNDS = '4';
require('dotenv').config({ quiet: true });

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createPool, migrate } = require('../src/db');
const { createApp } = require('../src/app');

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) throw new Error('Set TEST_DATABASE_URL to a throwaway database to run the tests.');

let pool;
let app;

before(async () => {
  pool = createPool(TEST_DB);
  await pool.query('DROP TABLE IF EXISTS items, lists, sessions, users CASCADE');
  await migrate(pool);
  app = createApp(pool);
});

after(async () => {
  await pool.end();
});

async function signUp(email, password = 'correct-horse-battery') {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/signup').send({ email, password });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return agent;
}

describe('authentication', () => {
  it('blocks signed-out access to list data', async () => {
    assert.equal((await request(app).get('/api/lists')).status, 401);
    assert.equal((await request(app).get('/api/lists/1')).status, 401);
    assert.equal((await request(app).post('/api/lists').send({ name: 'x' })).status, 401);
    assert.equal((await request(app).patch('/api/items/1').send({ done: true })).status, 401);
  });

  it('validates sign-up input', async () => {
    const empty = await request(app).post('/api/auth/signup').send({});
    assert.equal(empty.status, 400);
    assert.match(empty.body.error, /email and a password/i);

    const badEmail = await request(app).post('/api/auth/signup').send({ email: 'nope', password: 'longenough' });
    assert.equal(badEmail.status, 400);
    assert.match(badEmail.body.error, /valid email/i);

    const shortPw = await request(app).post('/api/auth/signup').send({ email: 'a@b.co', password: 'short' });
    assert.equal(shortPw.status, 400);
    assert.match(shortPw.body.error, /at least 8/i);
  });

  it('signs up, keeps the session, and rejects duplicates', async () => {
    const agent = await signUp('Alice@Example.com');
    const me = await agent.get('/api/auth/me');
    assert.equal(me.body.user.email, 'alice@example.com');

    const dup = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'alice@example.com', password: 'another-password' });
    assert.equal(dup.status, 409);
    assert.match(dup.body.error, /already exists/i);
  });

  it('stores only a bcrypt hash of the password', async () => {
    const { rows } = await pool.query("SELECT password_hash FROM users WHERE email = 'alice@example.com'");
    assert.match(rows[0].password_hash, /^\$2[aby]\$/);
    assert.ok(!rows[0].password_hash.includes('correct-horse-battery'));
  });

  it('sets a secure-by-default session cookie', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'alice@example.com', password: 'correct-horse-battery' });
    assert.equal(res.status, 200);
    const cookie = res.headers['set-cookie'].join(';');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
  });

  it('rejects wrong credentials and empty fields on login', async () => {
    const wrong = await request(app).post('/api/auth/login').send({ email: 'alice@example.com', password: 'wrong-password' });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error, 'Incorrect email or password.');

    const unknown = await request(app).post('/api/auth/login').send({ email: 'ghost@example.com', password: 'whatever123' });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.error, 'Incorrect email or password.');

    const empty = await request(app).post('/api/auth/login').send({ email: '', password: '' });
    assert.equal(empty.status, 400);
  });

  it('logs in and logs out', async () => {
    const agent = request.agent(app);
    const login = await agent.post('/api/auth/login').send({ email: 'ALICE@example.com ', password: 'correct-horse-battery' });
    assert.equal(login.status, 200);
    assert.equal((await agent.get('/api/lists')).status, 200);

    assert.equal((await agent.post('/api/auth/logout')).status, 204);
    assert.equal((await agent.get('/api/lists')).status, 401);
    assert.equal((await agent.get('/api/auth/me')).body.user, null);
  });

  it('blocks cross-origin state-changing requests', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ email: 'alice@example.com', password: 'correct-horse-battery' });
    assert.equal(res.status, 403);
  });
});

describe('lists and items', () => {
  let agent;
  let listId;

  before(async () => {
    agent = await signUp('bob@example.com');
  });

  it('creates, renames and lists lists', async () => {
    const empty = await agent.post('/api/lists').send({ name: '   ' });
    assert.equal(empty.status, 400);

    const created = await agent.post('/api/lists').send({ name: '  Groceries ' });
    assert.equal(created.status, 201);
    assert.equal(created.body.list.name, 'Groceries');
    listId = created.body.list.id;

    const renamed = await agent.patch(`/api/lists/${listId}`).send({ name: 'Food' });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.list.name, 'Food');

    const all = await agent.get('/api/lists');
    assert.deepEqual(
      all.body.lists.map((l) => l.name),
      ['Food']
    );
  });

  it('adds, edits, completes, reopens and deletes items with correct open counts', async () => {
    const empty = await agent.post(`/api/lists/${listId}/items`).send({ text: '' });
    assert.equal(empty.status, 400);

    const a = (await agent.post(`/api/lists/${listId}/items`).send({ text: 'Milk' })).body.item;
    const b = (await agent.post(`/api/lists/${listId}/items`).send({ text: 'Eggs', due_date: '2026-12-31' })).body.item;
    assert.equal(b.due_date, '2026-12-31');
    assert.equal(a.done, false);

    const badDate = await agent.post(`/api/lists/${listId}/items`).send({ text: 'x', due_date: '2026-02-30' });
    assert.equal(badDate.status, 400);

    const edited = await agent.patch(`/api/items/${a.id}`).send({ text: 'Oat milk' });
    assert.equal(edited.body.item.text, 'Oat milk');

    const done = await agent.patch(`/api/items/${a.id}`).send({ done: true });
    assert.equal(done.body.item.done, true);

    let list = (await agent.get(`/api/lists/${listId}`)).body.list;
    assert.equal(list.open_count, 1);
    assert.equal(list.total_count, 2);

    const reopened = await agent.patch(`/api/items/${a.id}`).send({ done: false });
    assert.equal(reopened.body.item.done, false);
    list = (await agent.get('/api/lists')).body.lists[0];
    assert.equal(list.open_count, 2);

    assert.equal((await agent.patch(`/api/items/${a.id}`).send({ done: 'yes' })).status, 400);

    assert.equal((await agent.delete(`/api/items/${b.id}`)).status, 204);
    const after = (await agent.get(`/api/lists/${listId}`)).body;
    assert.deepEqual(
      after.items.map((i) => i.text),
      ['Oat milk']
    );
  });

  it('clears completed items', async () => {
    const c = (await agent.post(`/api/lists/${listId}/items`).send({ text: 'Bread' })).body.item;
    await agent.patch(`/api/items/${c.id}`).send({ done: true });
    const res = await agent.delete(`/api/lists/${listId}/items/completed`);
    assert.equal(res.body.deleted, 1);
    const { items } = (await agent.get(`/api/lists/${listId}`)).body;
    assert.ok(items.every((i) => !i.done));
  });

  it('deletes a list and its items', async () => {
    const tmp = (await agent.post('/api/lists').send({ name: 'Temp' })).body.list;
    const item = (await agent.post(`/api/lists/${tmp.id}/items`).send({ text: 'x' })).body.item;
    assert.equal((await agent.delete(`/api/lists/${tmp.id}`)).status, 204);
    assert.equal((await agent.get(`/api/lists/${tmp.id}`)).status, 404);
    assert.equal((await agent.patch(`/api/items/${item.id}`).send({ done: true })).status, 404);
  });

  it('sees the same data from a second device (new session)', async () => {
    const other = request.agent(app);
    await other.post('/api/auth/login').send({ email: 'bob@example.com', password: 'correct-horse-battery' });
    const lists = (await other.get('/api/lists')).body.lists;
    assert.deepEqual(
      lists.map((l) => l.name),
      ['Food']
    );
  });
});

describe('data isolation between users', () => {
  let owner;
  let intruder;
  let list;
  let item;

  before(async () => {
    owner = await signUp('owner@example.com');
    intruder = await signUp('intruder@example.com');
    list = (await owner.post('/api/lists').send({ name: 'Private' })).body.list;
    item = (await owner.post(`/api/lists/${list.id}/items`).send({ text: 'Secret' })).body.item;
  });

  it("does not show another user's lists", async () => {
    const { lists } = (await intruder.get('/api/lists')).body;
    assert.equal(lists.length, 0);
  });

  it("cannot read, change or delete another user's list", async () => {
    assert.equal((await intruder.get(`/api/lists/${list.id}`)).status, 404);
    assert.equal((await intruder.patch(`/api/lists/${list.id}`).send({ name: 'Hacked' })).status, 404);
    assert.equal((await intruder.delete(`/api/lists/${list.id}`)).status, 404);
    assert.equal((await intruder.post(`/api/lists/${list.id}/items`).send({ text: 'Injected' })).status, 404);
    assert.equal((await intruder.delete(`/api/lists/${list.id}/items/completed`)).status, 404);
  });

  it("cannot change or delete another user's item", async () => {
    assert.equal((await intruder.patch(`/api/items/${item.id}`).send({ text: 'Hacked', done: true })).status, 404);
    assert.equal((await intruder.delete(`/api/items/${item.id}`)).status, 404);
  });

  it("leaves the owner's data untouched", async () => {
    const res = await owner.get(`/api/lists/${list.id}`);
    assert.equal(res.body.list.name, 'Private');
    assert.deepEqual(
      res.body.items.map((i) => [i.text, i.done]),
      [['Secret', false]]
    );
  });

  it('rejects malformed ids', async () => {
    assert.equal((await owner.get('/api/lists/abc')).status, 404);
    assert.equal((await owner.get('/api/lists/1%20OR%201=1')).status, 404);
    assert.equal((await owner.patch('/api/items/99999999999').send({ done: true })).status, 404);
  });
});
