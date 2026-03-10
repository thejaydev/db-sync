const express = require('express');
const jwt = require('jsonwebtoken');

const { createLogger } = require('../utils/logger');
const log = createLogger('auth');

const router = express.Router();

router.post('/login', (req, res) => {
  const { password } = req.body;

  if (!password) {
    return res.status(400).json({ success: false, error: 'Password is required' });
  }

  if (password !== process.env.APP_PASSWORD) {
    log.warn('Failed login attempt');
    return res.status(401).json({ success: false, error: 'Invalid password' });
  }

  const token = jwt.sign(
    { authenticated: true },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '8h' }
  );

  log.info('Login successful');
  res.json({ success: true, token });
});

module.exports = router;
