const express = require('express');
const { requireAuth } = require('../auth');

// Every query below is scoped to req.user.id. A list or item that belongs to
// someone else is reported as "not found", exactly like one that doesn't
// exist, so IDs in URLs or API calls can't be used to reach other users' data.

const NOT_FOUND = { error: 'Not found.' };

function parseId(value) {
  if (!/^\d{1,9}$/.test(value)) return null;
  return Number(value);
}

function cleanText(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\s+/g, ' ');
  return text.length >= 1 && text.length <= max ? text : null;
}

/** Returns undefined (field absent), null (clear it) or a valid 'YYYY-MM-DD', or false if invalid. */
function parseDueDate(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value ? value : false;
}

const LIST_COLUMNS = `
  l.id, l.name, l.created_at,
  COUNT(i.id)::int AS total_count,
  (COUNT(i.id) FILTER (WHERE NOT i.done))::int AS open_count`;

const ITEM_COLUMNS = 'i.id, i.list_id, i.text, i.done, i.due_date, i.created_at';

module.exports = function listRoutes(pool) {
  const router = express.Router();
  router.use(requireAuth);

  async function findList(listId, userId) {
    const { rows } = await pool.query(
      `SELECT ${LIST_COLUMNS}
         FROM lists l LEFT JOIN items i ON i.list_id = l.id
        WHERE l.id = $1 AND l.user_id = $2
        GROUP BY l.id`,
      [listId, userId]
    );
    return rows[0] || null;
  }

  // ---- Lists ---------------------------------------------------------------

  router.get('/lists', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT ${LIST_COLUMNS}
         FROM lists l LEFT JOIN items i ON i.list_id = l.id
        WHERE l.user_id = $1
        GROUP BY l.id
        ORDER BY l.created_at, l.id`,
      [req.user.id]
    );
    res.json({ lists: rows });
  });

  router.post('/lists', async (req, res) => {
    const name = cleanText(req.body?.name, 100);
    if (!name) return res.status(400).json({ error: 'Please give your list a name (up to 100 characters).' });
    const { rows } = await pool.query(
      `INSERT INTO lists (user_id, name) VALUES ($1, $2)
       RETURNING id, name, created_at, 0 AS total_count, 0 AS open_count`,
      [req.user.id, name]
    );
    res.status(201).json({ list: rows[0] });
  });

  router.get('/lists/:id', async (req, res) => {
    const id = parseId(req.params.id);
    const list = id && (await findList(id, req.user.id));
    if (!list) return res.status(404).json(NOT_FOUND);
    const { rows: items } = await pool.query(
      `SELECT ${ITEM_COLUMNS} FROM items i WHERE i.list_id = $1 ORDER BY i.created_at, i.id`,
      [id]
    );
    res.json({ list, items });
  });

  router.patch('/lists/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(404).json(NOT_FOUND);
    const name = cleanText(req.body?.name, 100);
    if (!name) return res.status(400).json({ error: 'Please give your list a name (up to 100 characters).' });
    const { rowCount } = await pool.query('UPDATE lists SET name = $1 WHERE id = $2 AND user_id = $3', [
      name,
      id,
      req.user.id,
    ]);
    if (!rowCount) return res.status(404).json(NOT_FOUND);
    res.json({ list: await findList(id, req.user.id) });
  });

  router.delete('/lists/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(404).json(NOT_FOUND);
    const { rowCount } = await pool.query('DELETE FROM lists WHERE id = $1 AND user_id = $2', [id, req.user.id]);
    if (!rowCount) return res.status(404).json(NOT_FOUND);
    res.status(204).end();
  });

  // ---- Items ---------------------------------------------------------------

  router.post('/lists/:id/items', async (req, res) => {
    const listId = parseId(req.params.id);
    if (!listId) return res.status(404).json(NOT_FOUND);
    const text = cleanText(req.body?.text, 500);
    if (!text) return res.status(400).json({ error: 'Please type something for the item (up to 500 characters).' });
    const dueDate = parseDueDate(req.body?.due_date);
    if (dueDate === false) return res.status(400).json({ error: 'That due date is not valid.' });

    // INSERT ... SELECT only inserts if the list belongs to this user.
    const { rows } = await pool.query(
      `INSERT INTO items (list_id, text, due_date)
       SELECT l.id, $3, $4 FROM lists l WHERE l.id = $1 AND l.user_id = $2
       RETURNING id, list_id, text, done, due_date, created_at`,
      [listId, req.user.id, text, dueDate ?? null]
    );
    if (!rows[0]) return res.status(404).json(NOT_FOUND);
    res.status(201).json({ item: rows[0] });
  });

  // "Clear completed": deletes every done item in one list.
  router.delete('/lists/:id/items/completed', async (req, res) => {
    const listId = parseId(req.params.id);
    if (!listId) return res.status(404).json(NOT_FOUND);
    const list = await findList(listId, req.user.id);
    if (!list) return res.status(404).json(NOT_FOUND);
    const { rowCount } = await pool.query('DELETE FROM items WHERE list_id = $1 AND done', [listId]);
    res.json({ deleted: rowCount });
  });

  router.patch('/items/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(404).json(NOT_FOUND);

    const sets = [];
    const values = [id, req.user.id];
    const body = req.body || {};

    if (body.text !== undefined) {
      const text = cleanText(body.text, 500);
      if (!text) return res.status(400).json({ error: 'An item needs some text (up to 500 characters).' });
      values.push(text);
      sets.push(`text = $${values.length}`);
    }
    if (body.done !== undefined) {
      if (typeof body.done !== 'boolean') return res.status(400).json({ error: '"done" must be true or false.' });
      values.push(body.done);
      sets.push(`done = $${values.length}`);
    }
    const dueDate = parseDueDate(body.due_date);
    if (dueDate === false) return res.status(400).json({ error: 'That due date is not valid.' });
    if (dueDate !== undefined) {
      values.push(dueDate);
      sets.push(`due_date = $${values.length}`);
    }
    if (!sets.length) return res.status(400).json({ error: 'Nothing to update.' });

    const { rows } = await pool.query(
      `UPDATE items i SET ${sets.join(', ')}
         FROM lists l
        WHERE i.id = $1 AND i.list_id = l.id AND l.user_id = $2
        RETURNING ${ITEM_COLUMNS}`,
      values
    );
    if (!rows[0]) return res.status(404).json(NOT_FOUND);
    res.json({ item: rows[0] });
  });

  router.delete('/items/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(404).json(NOT_FOUND);
    const { rowCount } = await pool.query(
      `DELETE FROM items i USING lists l
        WHERE i.id = $1 AND i.list_id = l.id AND l.user_id = $2`,
      [id, req.user.id]
    );
    if (!rowCount) return res.status(404).json(NOT_FOUND);
    res.status(204).end();
  });

  return router;
};
