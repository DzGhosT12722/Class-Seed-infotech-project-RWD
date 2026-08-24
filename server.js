/**
 * server.js — MyApp Backend
 *
 * Stack : Node.js + Express + sqlite3 (pure JS, no native build needed)
 * Auth  : bcryptjs password hashing + JWT tokens
 * Pay   : Stripe stub — ready to wire (see /api/checkout)
 *
 * Run   : node server.js
 * Port  : 3000 (configurable via PORT env var)
 */

const express   = require('express');
const cors      = require('cors');
const bcrypt    = require('bcryptjs');
const jwt       = require('jsonwebtoken');
const sqlite3   = require('sqlite3').verbose();
const path      = require('path');
const crypto     = require('crypto');
const nodemailer = require('nodemailer');
const Stripe     = require('stripe');
require('dotenv').config();

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const STRIPE_CURRENCY = String(process.env.STRIPE_CURRENCY || 'usd').toLowerCase();
const FRONTEND_URL = process.env.FRONTEND_URL || `http://localhost:${process.env.PORT || 3000}`;

// ── Config ────────────────────────────────────────────────────────────────────
const PORT        = process.env.PORT || 3000;
const JWT_SECRET  = process.env.JWT_SECRET || 'change_this_secret_in_production';
const SALT_ROUNDS = 12;

// Email configuration for password-reset verification codes.
// For Gmail, use an App Password (not your normal Gmail password).
const mailTransporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: Number(process.env.SMTP_PORT || 465),
  secure: String(process.env.SMTP_SECURE || 'true') === 'true',
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS
  }
});

function generateResetCode() {
  return crypto.randomInt(100000, 1000000).toString();
}

function hashResetCode(code) {
  return crypto.createHash('sha256').update(code).digest('hex');
}

// ── Database setup ────────────────────────────────────────────────────────────
const db = new sqlite3.Database(path.join(__dirname, 'myapp.db'), (err) => {
  if (err) {
    console.error('Could not open database:', err.message);
  } else {
    console.log('Connected to SQLite database.');
  }
});

// Helper: run a query that doesn't return rows (INSERT, UPDATE, CREATE TABLE)
function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

// Helper: get a single row
function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

// Helper: get multiple rows
function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

// ── Schema ────────────────────────────────────────────────────────────────────
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      name          TEXT    NOT NULL,
      email         TEXT    NOT NULL UNIQUE,
      password_hash TEXT    NOT NULL,
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS password_resets (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL,
      code_hash   TEXT    NOT NULL,
      expires_at  DATETIME NOT NULL,
      verified_at DATETIME,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS orders (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id         INTEGER NOT NULL,
      total_amount    REAL    NOT NULL,
      status          TEXT    NOT NULL DEFAULT 'pending',
      stripe_session  TEXT,
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS order_items (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id      INTEGER NOT NULL,
      product_name  TEXT    NOT NULL,
      price         REAL    NOT NULL,
      quantity      INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id)
    )
  `);
});

// ── Express app ───────────────────────────────────────────────────────────────
const app = express();

app.use(cors());

/**
 * POST /api/stripe-webhook
 * Stripe calls this endpoint after payment events.
 * Configure STRIPE_WEBHOOK_SECRET before using this in production.
 */
app.post('/api/stripe-webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(500).send('Stripe webhook is not configured.');
  }

  let event;
  try {
    const signature = req.headers['stripe-signature'];
    event = stripe.webhooks.constructEvent(req.body, signature, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Stripe webhook signature error:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object;
      const orderId = Number(session.metadata?.order_id);
      if (orderId) {
        await dbRun(
          'UPDATE orders SET status = ? WHERE id = ?',
          ['paid', orderId]
        );
      }
    }

    if (event.type === 'checkout.session.expired') {
      const session = event.data.object;
      const orderId = Number(session.metadata?.order_id);
      if (orderId) {
        await dbRun(
          'UPDATE orders SET status = ? WHERE id = ?',
          ['cancelled', orderId]
        );
      }
    }

    return res.json({ received: true });
  } catch (err) {
    console.error('Stripe webhook processing error:', err);
    return res.status(500).json({ error: 'Webhook processing failed.' });
  }
});

app.use(express.json());

// Serve the frontend files from the same directory
app.use(express.static(path.join(__dirname)));

// ── Auth Middleware ───────────────────────────────────────────────────────────
function authenticate(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'No token provided' });

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// ── Auth Routes ───────────────────────────────────────────────────────────────

/**
 * POST /api/register
 * Body: { name, email, password }
 */
app.post('/api/register', async (req, res) => {
  const { name, email, password } = req.body;

  if (!name || !email || !password) {
    return res.status(400).json({ error: 'name, email and password are required' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  try {
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    const result = await dbRun(
      'INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)',
      [name, email.toLowerCase(), passwordHash]
    );

    const token = jwt.sign(
      { id: result.lastID, email: email.toLowerCase(), name },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.status(201).json({
      message: 'Account created successfully',
      token,
      user: { id: result.lastID, name, email: email.toLowerCase() }
    });
  } catch (err) {
    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(409).json({ error: 'Email already registered' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
  }
});

/**
 * POST /api/login
 * Body: { email, password }
 */
app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }

  try {
    const userRow = await dbGet(
      'SELECT * FROM users WHERE email = ?',
      [email.toLowerCase()]
    );

    if (!userRow) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const match = await bcrypt.compare(password, userRow.password_hash);
    if (!match) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const token = jwt.sign(
      { id: userRow.id, email: userRow.email, name: userRow.name },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.json({
      message: 'Login successful',
      token,
      user: { id: userRow.id, name: userRow.name, email: userRow.email }
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
  }
});

/**
 * POST /api/forgot-password
 * Body: { email }
 * Generates a 6-digit code and emails it to the registered address.
 */
app.post('/api/forgot-password', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();

  if (!email) {
    return res.status(400).json({ error: 'Email address is required' });
  }

  try {
    const user = await dbGet(
      'SELECT id, name, email FROM users WHERE email = ?',
      [email]
    );

    if (!user) {
      return res.status(404).json({ error: 'No account was found with that email address' });
    }

    if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
      return res.status(500).json({
        error: 'Email service is not configured. Add SMTP_USER and SMTP_PASS to your .env file.'
      });
    }

    const code = generateResetCode();
    const codeHash = hashResetCode(code);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    // Invalidate previous reset codes for this user.
    await dbRun('DELETE FROM password_resets WHERE user_id = ?', [user.id]);

    await dbRun(
      'INSERT INTO password_resets (user_id, code_hash, expires_at) VALUES (?, ?, ?)',
      [user.id, codeHash, expiresAt]
    );

    await mailTransporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: user.email,
      subject: 'Password Reset Verification Code',
      text:
`Hello ${user.name},

Your password reset verification code is: ${code}

This code will expire in 10 minutes.

If you did not request a password reset, you can ignore this email.`
    });

    return res.json({ message: 'Verification code sent to your email.' });
  } catch (err) {
    console.error('Forgot password error:', err);
    return res.status(500).json({ error: 'Could not send the verification code.' });
  }
});

/**
 * POST /api/verify-reset-code
 * Body: { email, code }
 */
app.post('/api/verify-reset-code', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();

  if (!email || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Email and a valid 6-digit code are required' });
  }

  try {
    const reset = await dbGet(`
      SELECT pr.*
      FROM password_resets pr
      JOIN users u ON u.id = pr.user_id
      WHERE u.email = ?
      ORDER BY pr.created_at DESC
      LIMIT 1
    `, [email]);

    if (!reset) {
      return res.status(400).json({ error: 'No active verification code found. Request a new code.' });
    }

    if (new Date(reset.expires_at).getTime() < Date.now()) {
      await dbRun('DELETE FROM password_resets WHERE id = ?', [reset.id]);
      return res.status(400).json({ error: 'Verification code has expired. Request a new code.' });
    }

    if (hashResetCode(code) !== reset.code_hash) {
      return res.status(400).json({ error: 'Incorrect verification code.' });
    }

    await dbRun(
      'UPDATE password_resets SET verified_at = ? WHERE id = ?',
      [new Date().toISOString(), reset.id]
    );

    return res.json({ message: 'Code verified successfully.' });
  } catch (err) {
    console.error('Verify reset code error:', err);
    return res.status(500).json({ error: 'Server error' });
  }
});

/**
 * POST /api/reset-password
 * Body: { email, code, newPassword }
 */
app.post('/api/reset-password', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();
  const newPassword = String(req.body.newPassword || '');

  if (!email || !/^\d{6}$/.test(code) || !newPassword) {
    return res.status(400).json({ error: 'Email, code and new password are required' });
  }

  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  try {
    const reset = await dbGet(`
      SELECT pr.*, u.id AS user_id
      FROM password_resets pr
      JOIN users u ON u.id = pr.user_id
      WHERE u.email = ?
      ORDER BY pr.created_at DESC
      LIMIT 1
    `, [email]);

    if (!reset) {
      return res.status(400).json({ error: 'No active password reset request found.' });
    }

    if (!reset.verified_at) {
      return res.status(400).json({ error: 'Please verify the code first.' });
    }

    if (new Date(reset.expires_at).getTime() < Date.now()) {
      await dbRun('DELETE FROM password_resets WHERE id = ?', [reset.id]);
      return res.status(400).json({ error: 'Verification code has expired. Start again.' });
    }

    if (hashResetCode(code) !== reset.code_hash) {
      return res.status(400).json({ error: 'Invalid verification code.' });
    }

    const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);

    await dbRun(
      'UPDATE users SET password_hash = ? WHERE id = ?',
      [passwordHash, reset.user_id]
    );

    // Make the code single-use.
    await dbRun('DELETE FROM password_resets WHERE id = ?', [reset.id]);

    return res.json({ message: 'Password reset successfully.' });
  } catch (err) {
    console.error('Reset password error:', err);
    return res.status(500).json({ error: 'Server error' });
  }
});

/**
 * GET /api/me
 * Returns the current authenticated user's profile.
 */
app.get('/api/me', authenticate, async (req, res) => {
  try {
    const userRow = await dbGet(
      'SELECT id, name, email, created_at FROM users WHERE id = ?',
      [req.user.id]
    );
    if (!userRow) return res.status(404).json({ error: 'User not found' });
    return res.json({ user: userRow });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
  }
});

// ── Order / Payment Routes ────────────────────────────────────────────────────

/**
 * POST /api/checkout
 * Body: { items: [{ name, price, quantity }] }
 * Creates a local pending order and a Stripe Checkout Session.
 */
app.post('/api/checkout', authenticate, async (req, res) => {
  const { items } = req.body;

  if (!stripe) {
    return res.status(500).json({
      error: 'Stripe is not configured. Add STRIPE_SECRET_KEY to your .env file.'
    });
  }

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Cart is empty' });
  }

  // Never trust prices sent by the browser. These are the prices from shop.html.
  const catalog = {
    'Wireless Earbuds': 49.99,
    'Mechanical Keyboard': 89.99,
    'Smart Watch': 129.99,
    'Classic T-Shirt': 19.99,
    'Hooded Jacket': 64.99,
    'Backpack': 39.99,
    'Sunglasses': 24.99,
    'Leather Wallet': 29.99
  };

  const cleanItems = [];
  for (const item of items) {
    const name = String(item.name || '');
    const quantity = Number(item.quantity);
    if (!catalog[name] || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      return res.status(400).json({ error: 'Invalid cart item or quantity.' });
    }
    cleanItems.push({ name, price: catalog[name], quantity });
  }

  const total = cleanItems.reduce((sum, item) => sum + item.price * item.quantity, 0);

  try {
    const order = await dbRun(
      'INSERT INTO orders (user_id, total_amount, status) VALUES (?, ?, ?)',
      [req.user.id, total, 'pending']
    );
    const orderId = order.lastID;

    for (const item of cleanItems) {
      await dbRun(
        'INSERT INTO order_items (order_id, product_name, price, quantity) VALUES (?, ?, ?, ?)',
        [orderId, item.name, item.price, item.quantity]
      );
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: cleanItems.map(item => ({
        price_data: {
          currency: STRIPE_CURRENCY,
          product_data: { name: item.name },
          unit_amount: Math.round(item.price * 100)
        },
        quantity: item.quantity
      })),
      success_url: `${FRONTEND_URL}/success.html?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${FRONTEND_URL}/cancel.html?order_id=${orderId}`,
      metadata: {
        order_id: String(orderId),
        user_id: String(req.user.id)
      }
    });

    await dbRun(
      'UPDATE orders SET stripe_session = ? WHERE id = ?',
      [session.id, orderId]
    );

    return res.json({ url: session.url });
  } catch (err) {
    console.error('Stripe checkout error:', err);
    return res.status(500).json({ error: 'Could not create Stripe checkout session.' });
  }
});

/**
 * GET /api/orders
 * Returns order history for the logged-in user.
 */
app.get('/api/orders', authenticate, async (req, res) => {
  try {
    const orders = await dbAll(
      'SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC',
      [req.user.id]
    );

    const ordersWithItems = await Promise.all(
      orders.map(async (order) => {
        const items = await dbAll(
          'SELECT * FROM order_items WHERE order_id = ?',
          [order.id]
        );
        return { ...order, items };
      })
    );

    return res.json({ orders: ordersWithItems });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
  }
});

// ── Start server ──────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n✅ MyApp server running at http://localhost:${PORT}`);
  console.log(`   Frontend : http://localhost:${PORT}/index.html`);
  console.log(`   Register : POST http://localhost:${PORT}/api/register`);
  console.log(`   Login    : POST http://localhost:${PORT}/api/login\n`);
});
