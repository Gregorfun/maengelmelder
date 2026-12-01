// Posteingang des angemeldeten Benutzers.
import { Router } from 'express';
import { requireAnyRole } from '../auth.js';
import { id, notFound } from '../http.js';

const LIMIT = 50;

export default function messageRoutes({ db }) {
  const r = Router();
  r.use(requireAnyRole('fahrer', 'mechaniker', 'werkstatt', 'dispo'));

  const unread = (userId) => db.prepare('SELECT COUNT(*) FROM messages WHERE user_id = ? AND read_at IS NULL').pluck().get(userId);

  r.get('/', (req, res) => {
    const messages = db.prepare(`
      SELECT id, kind, title, body, route, created_at, read_at FROM messages
      WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`).all(req.user.id, LIMIT);
    res.json({ messages, unread: unread(req.user.id) });
  });

  r.get('/count', (req, res) => res.json({ unread: unread(req.user.id) }));

  r.post('/read-all', (req, res) => {
    db.prepare('UPDATE messages SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(new Date().toISOString(), req.user.id);
    res.json({ unread: 0 });
  });

  r.post('/:id/read', (req, res) => {
    const info = db.prepare('UPDATE messages SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?')
      .run(new Date().toISOString(), id(req.params.id, 'Nachricht'), req.user.id);
    if (!info.changes) throw notFound('Nachricht');
    res.json({ unread: unread(req.user.id) });
  });

  return r;
}
