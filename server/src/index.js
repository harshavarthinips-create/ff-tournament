
import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import session from 'express-session';
import connectPg from 'connect-pg-simple';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import Razorpay from 'razorpay';
import { z } from 'zod';
import { pool } from './db.js';

const app = express();
app.set('trust proxy', 1);

const FEE = 50;
const MAX_TEAMS = 10;

const UPI_ID = (process.env.UPI_ID || '').trim();
const UPI_NAME = (process.env.UPI_PAYEE_NAME || 'Summer Tournament 2026').trim();
const HOLD = Math.max(5, parseInt(process.env.UPI_HOLD_MINUTES || '30', 10) || 30);

const upiOn =
  /^[a-zA-Z0-9._-]{2,}@[a-zA-Z][a-zA-Z0-9.-]+$/.test(UPI_ID) &&
  !/^(your|example|xxx)/i.test(UPI_ID);

const rzpOn =
  !!process.env.RAZORPAY_KEY_ID &&
  !!process.env.RAZORPAY_KEY_SECRET &&
  !/xxx/i.test(process.env.RAZORPAY_KEY_ID);

const rzp = rzpOn
  ? new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    })
  : null;

const ACTIVE = "status<>'rejected' AND payment_status<>'rejected'";

const expireHolds = (c = pool) =>
  c.query(
    "DELETE FROM teams WHERE payment_status='awaiting_payment' AND created_at < now() - make_interval(mins => $1)",
    [HOLD]
  );

app.use(helmet());

// Mark Razorpay payment as paid only after amount verification.
async function markPaid(orderId, paymentId, amount) {
  const c = await pool.connect();

  try {
    await c.query('BEGIN');

    const { rows } = await c.query(
      'SELECT team_id, amount_paise FROM payments WHERE order_id=$1 FOR UPDATE',
      [orderId]
    );

    if (!rows[0] || rows[0].amount_paise !== amount) {
      await c.query('ROLLBACK');
      return false;
    }

    await c.query(
      "UPDATE payments SET status='paid', payment_id=$2 WHERE order_id=$1",
      [orderId, paymentId]
    );

    await c.query(
      "UPDATE teams SET payment_status='paid' WHERE id=$1",
      [rows[0].team_id]
    );

    await c.query('COMMIT');
    return true;

  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

// Razorpay webhook: raw body must be read before JSON middleware.
app.post(
  '/api/webhook/razorpay',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    try {
      if (!rzpOn || !process.env.RAZORPAY_WEBHOOK_SECRET) {
        return res.sendStatus(503);
      }

      const sig = req.get('x-razorpay-signature') || '';

      const exp = crypto
        .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
        .update(req.body)
        .digest('hex');

      if (
        sig.length !== exp.length ||
        !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp))
      ) {
        return res.sendStatus(400);
      }

      const ev = JSON.parse(req.body.toString());
      const p = ev?.payload?.payment?.entity;

      if (ev.event === 'payment.captured' && p) {
        await markPaid(p.order_id, p.id, p.amount);
      }

      return res.sendStatus(200);

    } catch (e) {
      console.error('Razorpay webhook error:', e.message);
      return res.sendStatus(400);
    }
  }
);

app.use(express.json({ limit: '20kb' }));

const PgStore = connectPg(session);

app.use(
  session({
    store: new PgStore({ pool, tableName: 'session' }),
    name: 'sid',
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: 1000 * 60 * 60 * 4
    }
  })
);

// CSRF protection
app.use((req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    if (req.path !== '/api/webhook/razorpay') {
      if (
        req.get('x-requested-with') !== 'ff-web' ||
        (req.get('origin') && req.get('origin') !== process.env.CLIENT_ORIGIN)
      ) {
        return res.sendStatus(403);
      }
    }
  }

  next();
});

app.use('/api', rateLimit({ windowMs: 60_000, limit: 60 }));

const strict = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10
});

const clean = z.string().trim().min(1).max(60);

const Reg = z.object({
  teamName: clean,
  leaderName: clean,
  leaderMobile: z.string().regex(/^[6-9]\d{9}$/),
  playerCount: z.union([z.literal(3), z.literal(4)]),
  players: z.array(
    z.object({
      name: clean,
      uid: z.string().regex(/^\d{6,14}$/),
      ign: clean
    })
  ).min(3).max(4)
})
.refine(d => d.players.length === d.playerCount, 'player count mismatch')
.refine(
  d => new Set(d.players.map(p => p.uid)).size === d.players.length,
  'duplicate UID in team'
);

// Live availability
app.get('/api/availability', async (req, res) => {
  try {
    await expireHolds();

    const result = await pool.query(
      `SELECT COUNT(*)::int AS total FROM teams WHERE ${ACTIVE}`
    );

    const registered = result.rows[0].total;

    res.json({
      registered,
      maximum: MAX_TEAMS,
      available: Math.max(0, MAX_TEAMS - registered),
      full: registered >= MAX_TEAMS
    });

  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Unable to fetch availability' });
  }
});

// Razorpay registration
app.post('/api/register', strict, async (req, res) => {
  if (!rzpOn || !rzp) {
    return res.status(503).json({
      error: 'Razorpay payment is not configured yet'
    });
  }

  const r = Reg.safeParse(req.body);

  if (!r.success) {
    return res.status(400).json({
      error: r.error.issues[0].message
    });
  }

  const d = r.data;
  const amount = d.playerCount * FEE * 100;
  const regId = 'FF26-' + crypto.randomBytes(4).toString('hex').toUpperCase();

  const c = await pool.connect();

  try {
    await c.query('BEGIN');

    await c.query('SELECT pg_advisory_xact_lock($1)', [20261219]);

    await expireHolds(c);

    const countResult = await c.query(
      `SELECT COUNT(*)::int AS total FROM teams WHERE ${ACTIVE}`
    );

    if (countResult.rows[0].total >= MAX_TEAMS) {
      await c.query('ROLLBACK');

      return res.status(409).json({
        error: 'Sorry! All 10 tournament slots are full.'
      });
    }

    const t = await c.query(
      `INSERT INTO teams
      (reg_id,team_name,leader_name,leader_mobile,player_count,amount_paise)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
      [regId, d.teamName, d.leaderName, d.leaderMobile, d.playerCount, amount]
    );

    for (const p of d.players) {
      await c.query(
        'INSERT INTO players(team_id,name,ff_uid,ign) VALUES($1,$2,$3,$4)',
        [t.rows[0].id, p.name, p.uid, p.ign]
      );
    }

    const order = await rzp.orders.create({
      amount,
      currency: 'INR',
      receipt: regId
    });

    await c.query(
      'INSERT INTO payments(team_id,order_id,amount_paise) VALUES($1,$2,$3)',
      [t.rows[0].id, order.id, amount]
    );

    await c.query('COMMIT');

    res.json({
      regId,
      orderId: order.id,
      amount,
      keyId: process.env.RAZORPAY_KEY_ID
    });

  } catch (e) {
    await c.query('ROLLBACK');

    console.error('Registration error:', e.message);

    res.status(e.code === '23505' ? 409 : 500).json({
      error: e.code === '23505'
        ? 'Team name or a Free Fire UID is already registered'
        : 'Server error'
    });

  } finally {
    c.release();
  }
});

// Razorpay verification
app.post('/api/verify', strict, async (req, res) => {
  if (!rzpOn || !rzp) {
    return res.status(503).json({
      error: 'Razorpay payment is not configured'
    });
  }

  try {
    const { orderId, paymentId, signature } = req.body || {};

    if (
      typeof orderId !== 'string' ||
      typeof paymentId !== 'string' ||
      typeof signature !== 'string'
    ) {
      return res.status(400).json({ error: 'Invalid payment details' });
    }

    const exp = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    if (
      signature.length !== exp.length ||
      !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(exp))
    ) {
      return res.status(400).json({ error: 'Bad signature' });
    }

    const pay = await rzp.payments.fetch(paymentId);

    // Only captured payments are accepted.
    if (
      pay.order_id !== orderId ||
      pay.status !== 'captured' ||
      pay.currency !== 'INR'
    ) {
      return res.status(400).json({
        error: 'Payment not confirmed'
      });
    }

    if (!(await markPaid(orderId, paymentId, pay.amount))) {
      return res.status(400).json({
        error: 'Amount mismatch'
      });
    }

    const { rows } = await pool.query(
      `SELECT t.reg_id,t.team_name,t.leader_name,t.player_count,
      t.amount_paise,t.payment_status
      FROM payments p JOIN teams t ON t.id=p.team_id
      WHERE p.order_id=$1`,
      [orderId]
    );

    if (!rows[0]) {
      return res.status(404).json({ error: 'Registration not found' });
    }

    res.json(rows[0]);

  } catch (e) {
    console.error('Payment verification error:', e.message);
    res.status(500).json({ error: 'Payment verification failed' });
  }
});

// Payment configuration
app.get('/api/payment-config', (req, res) => {
  res.json({
    razorpayEnabled: rzpOn,
    upiEnabled: upiOn,
    upiHoldMinutes: HOLD
  });
});

// UPI registration
app.post('/api/register-upi', strict, async (req, res) => {
  if (!upiOn) {
    return res.status(503).json({
      error: 'UPI payment is not configured yet'
    });
  }

  const r = Reg.safeParse(req.body);

  if (!r.success) {
    return res.status(400).json({
      error: r.error.issues[0].message
    });
  }

  const d = r.data;
  const amount = d.playerCount * FEE * 100;
  const regId = 'FF26-' + crypto.randomBytes(4).toString('hex').toUpperCase();

  const c = await pool.connect();

  try {
    await c.query('BEGIN');

    await c.query('SELECT pg_advisory_xact_lock($1)', [20261219]);

    await expireHolds(c);

    const n = await c.query(
      `SELECT COUNT(*)::int AS total FROM teams WHERE ${ACTIVE}`
    );

    if (n.rows[0].total >= MAX_TEAMS) {
      await c.query('ROLLBACK');

      return res.status(409).json({
        error: 'Sorry! All 10 tournament slots are full.'
      });
    }

    const t = await c.query(
      `INSERT INTO teams
      (reg_id,team_name,leader_name,leader_mobile,player_count,amount_paise,payment_status)
      VALUES($1,$2,$3,$4,$5,$6,'awaiting_payment')
      RETURNING id,created_at`,
      [regId, d.teamName, d.leaderName, d.leaderMobile, d.playerCount, amount]
    );

    for (const p of d.players) {
      await c.query(
        'INSERT INTO players(team_id,name,ff_uid,ign) VALUES($1,$2,$3,$4)',
        [t.rows[0].id, p.name, p.uid, p.ign]
      );
    }

    await c.query(
      'INSERT INTO payments(team_id,order_id,amount_paise) VALUES($1,$2,$3)',
      [t.rows[0].id, 'UPI-' + regId, amount]
    );

    await c.query('COMMIT');

    const upiLink =
      `upi://pay?pa=${encodeURIComponent(UPI_ID).replace('%40', '@')}` +
      `&pn=${encodeURIComponent(UPI_NAME)}` +
      `&am=${(amount / 100).toFixed(2)}&cu=INR&tn=${regId}`;

    res.json({
      regId,
      amount,
      upiLink,
      upiId: UPI_ID,
      payeeName: UPI_NAME,
      holdMinutes: HOLD,
      expiresAt: new Date(
        t.rows[0].created_at.getTime() + HOLD * 60000
      ).toISOString()
    });

  } catch (e) {
    await c.query('ROLLBACK');

    console.error('UPI registration error:', e.message);

    res.status(e.code === '23505' ? 409 : 500).json({
      error: e.code === '23505'
        ? 'Team name or a Free Fire UID is already registered'
        : 'Server error'
    });

  } finally {
    c.release();
  }
});

// UPI UTR submission
app.post('/api/upi/confirm', strict, async (req, res) => {
  const { regId, utr } = req.body || {};

  if (
    !/^FF26-[0-9A-F]{8}$/.test(String(regId)) ||
    !/^\d{12}$/.test(String(utr))
  ) {
    return res.status(400).json({
      error: 'Enter the 12-digit UTR / reference number from your UPI app'
    });
  }

  const c = await pool.connect();

  try {
    await c.query('BEGIN');

    const { rows } = await c.query(
      `SELECT t.id,t.payment_status,t.created_at,p.order_id
       FROM teams t JOIN payments p ON p.team_id=t.id
       WHERE t.reg_id=$1 FOR UPDATE OF t`,
      [regId]
    );

    if (!rows[0] || !rows[0].order_id.startsWith('UPI-')) {
      await c.query('ROLLBACK');

      return res.status(404).json({
        error: 'Registration not found or its hold expired. Contact support with your UTR.'
      });
    }

    const team = rows[0];

    if (
      team.payment_status === 'awaiting_payment' &&
      Date.now() - new Date(team.created_at).getTime() > HOLD * 60000
    ) {
      await c.query('DELETE FROM teams WHERE id=$1', [team.id]);
      await c.query('COMMIT');

      return res.status(410).json({
        error: 'Your payment hold has expired. Please register again.'
      });
    }

    if (
      !['awaiting_payment', 'pending_verification'].includes(team.payment_status)
    ) {
      await c.query('ROLLBACK');

      return res.status(409).json({
        error: 'Payment already processed'
      });
    }

    await c.query(
      "UPDATE payments SET payment_id=$2,status='submitted' WHERE team_id=$1",
      [team.id, String(utr)]
    );

    await c.query(
      "UPDATE teams SET payment_status='pending_verification' WHERE id=$1",
      [team.id]
    );

    await c.query('COMMIT');

    const out = await pool.query(
      `SELECT reg_id,team_name,leader_name,player_count,
      amount_paise,payment_status
      FROM teams WHERE reg_id=$1`,
      [regId]
    );

    res.json(out.rows[0]);

  } catch (e) {
    await c.query('ROLLBACK');

    console.error('UTR submission error:', e.message);

    res.status(e.code === '23505' ? 409 : 500).json({
      error: e.code === '23505'
        ? 'This UTR was already submitted'
        : 'Server error'
    });

  } finally {
    c.release();
  }
});

// Admin authentication
const needAdmin = (req, res, next) =>
  req.session.adminId ? next() : res.sendStatus(401);

app.post('/api/admin/login', strict, async (req, res) => {
  try {
    const { email, password } = req.body || {};

    const { rows } = await pool.query(
      'SELECT * FROM admins WHERE email=$1',
      [String(email || '').toLowerCase()]
    );

    const ok = await bcrypt.compare(
      String(password || ''),
      rows[0]?.password_hash ||
      '$2b$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi'
    );

    if (!rows[0] || !ok) {
      return res.status(401).json({
        error: 'Invalid credentials'
      });
    }

    req.session.regenerate(err => {
      if (err) {
        return res.status(500).json({
          error: 'Unable to create admin session'
        });
      }

      req.session.adminId = rows[0].id;

      req.session.save(err => {
        if (err) {
          return res.status(500).json({
            error: 'Unable to save admin session'
          });
        }

        res.json({ ok: true });
      });
    });

  } catch (e) {
    console.error('Admin login error:', e.message);
    res.status(500).json({ error: 'Login failed' });
  }
});

app.post('/api/admin/logout', needAdmin, (req, res) => {
  req.session.destroy(() => res.sendStatus(204));
});

app.get('/api/admin/me', needAdmin, (req, res) => {
  res.json({ ok: true });
});

// Admin team list
app.get('/api/admin/teams', needAdmin, async (req, res) => {
  try {
    const q = `%${req.query.q || ''}%`;
    const pay = req.query.payment || '';

    const { rows } = await pool.query(
      `SELECT t.*,
       COALESCE(
         json_agg(
           json_build_object(
             'name',p.name,
             'uid',p.ff_uid,
             'ign',p.ign
           )
         ) FILTER (WHERE p.id IS NOT NULL),
         '[]'
       ) players,
       (SELECT payment_id FROM payments WHERE team_id=t.id) payment_id
       FROM teams t
       LEFT JOIN players p ON p.team_id=t.id
       WHERE
         (t.team_name ILIKE $1 OR t.reg_id ILIKE $1 OR t.leader_name ILIKE $1)
         AND ($2='' OR t.payment_status=$2)
       GROUP BY t.id
       ORDER BY t.created_at DESC`,
      [q, pay]
    );

    const paid = rows.filter(r => r.payment_status === 'paid');

    res.json({
      teams: rows,
      stats: {
        teams: rows.length,
        players: rows.reduce((s, r) => s + r.player_count, 0),
        collectedPaise: paid.reduce((s, r) => s + r.amount_paise, 0)
      }
    });

  } catch (e) {
    console.error('Admin teams error:', e.message);
    res.status(500).json({ error: 'Unable to load teams' });
  }
});

// Admin approve/reject team
app.patch('/api/admin/teams/:id/status', needAdmin, async (req, res) => {
  const status = req.body?.status;
  const id = Number(req.params.id);

  if (!Number.isInteger(id) || id <= 0) {
    return res.sendStatus(400);
  }

  if (!['approved', 'rejected', 'pending'].includes(status)) {
    return res.sendStatus(400);
  }

  try {
    const { rows } = await pool.query(
      'SELECT payment_status FROM teams WHERE id=$1',
      [id]
    );

    if (!rows[0]) {
      return res.sendStatus(404);
    }

    if (status === 'approved' && rows[0].payment_status !== 'paid') {
      return res.status(409).json({
        error: 'Payment must be verified before approving this team'
      });
    }

    await pool.query(
      'UPDATE teams SET status=$1 WHERE id=$2',
      [status, id]
    );

    res.sendStatus(204);

  } catch (e) {
    console.error('Admin status error:', e.message);
    res.sendStatus(500);
  }
});

// Admin UPI payment verification
app.post('/api/admin/teams/:id/verify-payment', needAdmin, async (req, res) => {
  const act = req.body?.action;
  const id = Number(req.params.id);

  if (
    !Number.isInteger(id) ||
    id <= 0 ||
    !['verify', 'reject'].includes(act)
  ) {
    return res.sendStatus(400);
  }

  const c = await pool.connect();

  try {
    await c.query('BEGIN');

    const { rows } = await c.query(
      'SELECT payment_status FROM teams WHERE id=$1 FOR UPDATE',
      [id]
    );

    if (!rows[0]) {
      await c.query('ROLLBACK');
      return res.sendStatus(404);
    }

    if (rows[0].payment_status !== 'pending_verification') {
      await c.query('ROLLBACK');

      return res.status(409).json({
        error: 'Not waiting for verification'
      });
    }

    const ok = act === 'verify';

    await c.query(
      'UPDATE payments SET status=$2 WHERE team_id=$1',
      [id, ok ? 'paid' : 'rejected']
    );

    await c.query(
      'UPDATE teams SET payment_status=$2 WHERE id=$1',
      [id, ok ? 'paid' : 'rejected']
    );

    await c.query('COMMIT');
    res.sendStatus(204);

  } catch (e) {
    await c.query('ROLLBACK');

    console.error('Admin payment verification error:', e.message);
    res.sendStatus(500);

  } finally {
    c.release();
  }
});

// Admin delete team
app.delete('/api/admin/teams/:id', needAdmin, async (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isInteger(id) || id <= 0) {
    return res.sendStatus(400);
  }

  try {
    await pool.query('DELETE FROM teams WHERE id=$1', [id]);
    res.sendStatus(204);

  } catch (e) {
    console.error('Admin delete error:', e.message);
    res.sendStatus(500);
  }
});

// Admin CSV export
app.get('/api/admin/export.csv', needAdmin, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT
       t.reg_id,t.team_name,t.leader_name,t.leader_mobile,
       t.player_count,t.amount_paise/100 amount,
       t.payment_status,t.status,pm.payment_id,
       p.name,p.ff_uid,p.ign
       FROM teams t
       JOIN players p ON p.team_id=t.id
       LEFT JOIN payments pm ON pm.team_id=t.id
       ORDER BY t.id`
    );

    const esc = v => {
      let s = String(v ?? '');

      if (/^[=+\-@]/.test(s)) {
        s = "'" + s;
      }

      return `"${s.replace(/"/g, '""')}"`;
    };

    const head = Object.keys(rows[0] || { reg_id: 1 });

    res
      .type('text/csv')
      .attachment('registrations.csv')
      .send([
        head.join(','),
        ...rows.map(r => head.map(h => esc(r[h])).join(','))
      ].join('\n'));

  } catch (e) {
    console.error('CSV export error:', e.message);
    res.status(500).json({ error: 'CSV export failed' });
  }
});

// Start server
const PORT = process.env.PORT || 4000;

app.listen(PORT, () => {
  console.log(`Free Fire tournament server running on port ${PORT}`);
  console.log(`Razorpay enabled: ${rzpOn}`);
  console.log(`UPI enabled: ${upiOn}`);
});
