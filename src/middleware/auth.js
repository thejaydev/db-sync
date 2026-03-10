const jwt = require('jsonwebtoken');
const { createLogger } = require('../utils/logger');
const log = createLogger('middleware:auth');

function requireAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.startsWith('Bearer ') && authHeader.slice(7);

  if (!token) {
    log.warn('Request missing auth token');
    return res.status(401).json({ success: false, error: 'Authentication required' });
  }

  try {
    jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch (err) {
    log.warn(`Invalid token: ${err.message}`);
    return res.status(401).json({ success: false, error: 'Invalid or expired token' });
  }
}

module.exports = { requireAuth };
