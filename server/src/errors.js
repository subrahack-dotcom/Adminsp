import { describeDbError } from './db/pool.js';
export class ApiError extends Error {
  // `detail` is the full reason; only the main admin ever sees it (see errorHandler).
  constructor(status, message, detail) { super(message); this.status = status; if (detail) this.detail = detail; }
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  if (error.name === 'ZodError') return res.status(400).json({ error: 'Invalid input', fields: error.issues.map(i => ({ field: i.path.join('.'), message: i.message })) });
  if (error instanceof ApiError) return res.status(error.status).json({ error: error.detail && req.admin?.role === 'admin' ? error.detail : error.message });
  if (error.code === '23505') return res.status(409).json({ error: 'A record with this value already exists' });
  if (error.code === '23503') return res.status(409).json({ error: 'Related record is missing or still in use' });
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large' });
  console.error(`request_failed ${req.method} ${req.path} requestId=${req.requestId} ${describeDbError(error)}`);
  return res.status(500).json({ error: 'Request could not be completed', requestId: req.requestId });
}