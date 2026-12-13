
import { useState, useEffect } from 'react';
import QRCode from 'qrcode';
import { api } from './api';

declare const Razorpay: any;

type P = { name: string; uid: string; ign: string };
type Availability = { registered: number; maximum: number; available: number; full: boolean };
type Config = { razorpayEnabled: boolean; upiEnabled: boolean };
type Upi = { regId: string; amount: number; upiLink: string; upiId: string; payeeName: string; expiresAt: string };

const blank = (): P => ({ name: '', uid: '', ign: '' });
const WA = import.meta.env.VITE_SUPPORT_WHATSAPP as string | undefined;
const MAIL = import.meta.env.VITE_SUPPORT_EMAIL as string | undefined;

export default function Register() {
  const [team, setTeam] = useState({ teamName: '', leaderName: '', leaderMobile: '' });
  const [count, setCount] = useState<3 | 4>(3);
  const [players, setPlayers] = useState<P[]>([blank(), blank(), blank(), blank()]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<any>(null);
  const [availability, setAvailability] = useState<Availability>({ registered: 0, maximum: 10, available: 10, full: false });
  const [cfg, setCfg] = useState<Config>({ razorpayEnabled: true, upiEnabled: false });
  const [method, setMethod] = useState<'upi' | 'razorpay'>('razorpay');
  const [upi, setUpi] = useState<Upi | null>(null);
  const [qr, setQr] = useState('');
  const [utr, setUtr] = useState('');
  const [left, setLeft] = useState(0);

  const fee = count * 50;

  async function loadAvailability() {
    try {
      setAvailability(await api('/availability'));
    } catch (e) {
      console.error('Availability fetch failed:', e);
    }
  }

  useEffect(() => {
    loadAvailability();
    const timer = setInterval(loadAvailability, 10000);
    api('/payment-config')
      .then((c: Config) => {
        setCfg(c);
        setMethod(c.upiEnabled ? 'upi' : 'razorpay');
      })
      .catch(() => {});
    return () => clearInterval(timer);
  }, []);

  // QR is generated in the browser from the server-built UPI link.
  useEffect(() => {
    if (!upi) return;
    QRCode.toDataURL(upi.upiLink, {
      width: 280,
      margin: 1,
      errorCorrectionLevel: 'M'
    }).then(setQr);

    const tick = () => setLeft(
      Math.max(0, Math.floor((new Date(upi.expiresAt).getTime() - Date.now()) / 1000))
    );

    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [upi]);

  const set = (i: number, k: keyof P, v: string) =>
    setPlayers(p => p.map((x, j) => (j === i ? { ...x, [k]: v } : x)));

  const payload = () => ({
    ...team,
    playerCount: count,
    players: players.slice(0, count)
  });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    setBusy(true);

    try {
      const latest = await api('/availability');
      setAvailability(latest);

      if (latest.full) {
        setErr('Sorry! All 10 tournament slots are full.');
        setBusy(false);
        return;
      }

      if (method === 'upi') {
        setUpi(await api('/register-upi', 'POST', payload()));
        setBusy(false);
        setTimeout(() => {
          document.getElementById('pay')?.scrollIntoView({ behavior: 'smooth' });
        }, 100);
        return;
      }

      const o = await api('/register', 'POST', payload());

      const rz = new Razorpay({
        key: o.keyId,
        order_id: o.orderId,
        name: 'Summer Tournament 2026',
        description: `Entry – ${o.regId}`,
        theme: { color: '#ff303d' },
        modal: { ondismiss: () => setBusy(false) },
        handler: async (r: any) => {
          try {
            setDone(await api('/verify', 'POST', {
              orderId: r.razorpay_order_id,
              paymentId: r.razorpay_payment_id,
              signature: r.razorpay_signature
            }));
            await loadAvailability();
          } catch (x: any) {
            setErr(x.message);
          }
          setBusy(false);
        }
      });

      rz.open();
    } catch (x: any) {
      setErr(x.message);
      await loadAvailability();
      setBusy(false);
    }
  }

  async function sendUtr(e: React.FormEvent) {
    e.preventDefault();
    if (!upi) return;

    setErr('');
    setBusy(true);

    try {
      setDone(await api('/upi/confirm', 'POST', {
        regId: upi.regId,
        utr
      }));
      await loadAvailability();
    } catch (x: any) {
      setErr(x.message);
    }

    setBusy(false);
  }

  const Deco = () => (
    <>
      <div className="ff-deco ff-ring hidden md:block"
        style={{ width: 220, height: 220, left: -70, top: 120 }} />
      <div className="ff-deco ff-ring hidden md:block"
        style={{ width: 300, height: 300, right: -110, top: 380 }} />
      <div className="ff-deco ff-slash"
        style={{ left: -30, top: 70, width: 200 }} />
      <div className="ff-deco ff-slash"
        style={{ right: -40, top: 150, width: 240 }} />
      <div className="ff-deco ff-slash hidden sm:block"
        style={{ left: -50, top: 1050, width: 220 }} />
    </>
  );

  // ---------- Result screen ----------
  if (done) {
    const paid = done.payment_status === 'paid';

    return (
      <div className="ff-page px-4 py-10">
        <Deco />
        <main className="relative z-10 mx-auto mt-14 max-w-lg">
          <div className="ff-card flat text-center ff-rise">
            <div className="text-5xl">{paid ? '🏆' : '⏳'}</div>

            <h1 className="ff-title mt-2 text-2xl sm:text-3xl">
              {paid ? 'REGISTRATION SUCCESSFUL' : 'PAYMENT SUBMITTED'}
            </h1>

            {!paid && (
              <p className="mt-2">
                Your slot is held. An admin will verify your payment against
                the UTR you entered. Your registration is confirmed only after that.
              </p>
            )}

            <dl className="mt-5 space-y-2 text-left text-lg">
              {[
                ['Registration ID', done.reg_id],
                ['Team', done.team_name],
                ['Leader', done.leader_name],
                ['Players', done.player_count],
                [paid ? 'Amount Paid' : 'Amount', '₹' + done.amount_paise / 100],
                ['Payment', paid ? 'Paid' : 'Pending verification']
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between border-b pb-1">
                  <dt>{k}</dt>
                  <dd className="font-bold">{v}</dd>
                </div>
              ))}
            </dl>

            <p className="mt-4 text-sm">
              Save your Registration ID. See you on 19 December 2026!
            </p>
          </div>
        </main>
      </div>
    );
  }

  const chips = [
    ['🎮', 'Free Fire'],
    ['🎯', 'Battle Royale'],
    ['👥', 'Squad (3–4 Players)'],
    ['📶', 'Online'],
    ['📅', '19 Dec 2026']
  ];

  const info = [
    ['🗓️', 'Date', '19 December 2026'],
    ['🎮', 'Game', 'Free Fire'],
    ['🎯', 'Match', 'Battle Royale'],
    ['👥', 'Mode', 'Squad • 3 or 4 players'],
    ['📶', 'Type', 'Online'],
    ['🏁', 'Teams', 'Maximum 10']
  ];

  const rules = [
    'Teams must have 3 or 4 players. Every player needs a valid Free Fire UID.',
    'Team names and UIDs must be unique; duplicates are rejected.',
    'Entry fee is ₹50 per player: ₹150 for 3 players, ₹200 for 4 players.',
    'Only 10 teams are accepted. A slot is confirmed after payment is verified.',
    'UPI payers: pay the exact amount shown, then submit the 12-digit UTR within the time limit or the held slot is released.',
    'Hacks, emulator cheating and teaming with other squads lead to disqualification.',
    'Room ID and password are shared with verified teams before the match.'
  ];

  const mm = String(Math.floor(left / 60)).padStart(2, '0');
  const ss = String(left % 60).padStart(2, '0');

  return (
    <div className="ff-page pb-16">
      <Deco />

      <main className="relative z-10 mx-auto max-w-4xl px-4 pt-8 sm:pt-12">

        {/* HERO */}
        <header className="ff-rise text-center">

          {/* FREE FIRE HERO IMAGE */}
          <img
            src="/images/hero-character.png"
            alt="Free Fire Tournament Character"
            className="mx-auto mb-5 h-48 w-full max-w-xs object-contain drop-shadow-2xl sm:h-64"
          />

          <div className="ff-float mx-auto mb-2 text-5xl">🪂</div>

          <p className="ff-title text-2xl sm:text-4xl">
            FREE <span className="text-orange-500">FIRE</span>
          </p>

          <h1 className="ff-title mt-2 text-5xl sm:text-7xl md:text-8xl">
            SUMMER
          </h1>

          <div className="ff-brush mx-auto mt-2 inline-block px-5 py-2 sm:px-8">
            <span className="ff-title text-xl sm:text-4xl md:text-5xl">
              TOURNAMENT
            </span>
            <span className="ff-title text-xl sm:text-4xl md:text-5xl">
              {' '}2026
            </span>
          </div>

          <ul className="mt-6 flex flex-wrap justify-center gap-2 text-sm sm:text-base">
            {chips.map(([i, t]) => (
              <li key={t} className="rounded-full border-2 px-3 py-1 font-bold">
                {i} {t}
              </li>
            ))}
          </ul>

          <a href="#register" className="ff-btn mt-6 text-lg">
            REGISTER NOW ➜
          </a>
        </header>

        {/* PRIZE + FEES */}
        <section className="mt-10">
          <h2 className="ff-h2">PRIZE POOL</h2>

          <div className="ff-dark mx-auto mt-5 max-w-xl p-5 text-center">
            <div className="text-5xl ff-float">🏆</div>
            <div className="text-sm tracking-widest">1ST PRIZE</div>
            <div className="ff-title ff-gradtext text-5xl sm:text-6xl">
              ₹1,000
            </div>
            <div className="mt-3">Entry fee ₹50 per player</div>
          </div>

          <div className="mx-auto mt-5 grid max-w-xl grid-cols-2 gap-3">
            {([3, 4] as const).map(n => (
              <div key={n} className="ff-card flat text-center">
                <div>{n} PLAYERS</div>
                <div className="ff-title text-3xl">₹{n * 50}</div>
              </div>
            ))}
          </div>
        </section>

        {/* LIVE SLOTS */}
        <section className="mt-10">
          <h2 className="ff-h2">TOURNAMENT SLOTS</h2>

          <div className="ff-card flat mx-auto mt-5 max-w-md text-center">
            <p className="ff-live inline-block rounded-full px-6 py-1 text-4xl font-black">
              {availability.registered} / {availability.maximum}
            </p>

            <p className="mt-1">Teams Registered</p>

            <div className="mx-auto mt-3 flex max-w-xs gap-1" aria-hidden="true">
              {Array.from({ length: availability.maximum }).map((_, i) => (
                <span
                  key={i}
                  className={`ff-pip ${i < availability.registered ? 'on' : ''}`}
                />
              ))}
            </div>

            <p className={`mx-auto mt-3 inline-block rounded-full border px-4 py-0.5 font-bold ${
              availability.full
                ? 'border-red-300 text-red-600'
                : 'border-green-300 text-green-600'
            }`}>
              {availability.full
                ? 'REGISTRATION FULL'
                : `${availability.available} Slots Available`}
            </p>

            <p className="mt-2 text-xs">Live • updates every 10 seconds</p>
          </div>
        </section>

        {/* TOURNAMENT INFO */}
        <section className="mt-10">
          <h2 className="ff-h2">TOURNAMENT INFO</h2>

          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {info.map(([i, k, v]) => (
              <div key={k} className="ff-card text-center">
                <div className="text-3xl">{i}</div>
                <div className="text-sm">{k}</div>
                <div className="font-bold">{v}</div>
              </div>
            ))}
          </div>
        </section>

        {/* RULES */}
        <section className="mt-10">
          <h2 className="ff-h2">RULES</h2>

          <ol className="ff-card flat mt-5 space-y-2">
            {rules.map((r, i) => (
              <li key={i} className="flex gap-3">
                <span className="ff-title text-orange-500">{i + 1}</span>
                <span>{r}</span>
              </li>
            ))}
          </ol>
        </section>

        {/* REGISTER */}
        <section id="register" className="mt-12 scroll-mt-6">
          <h2 className="ff-h2">👥 TEAM REGISTRATION</h2>

          <form onSubmit={submit} className="mx-auto mt-5 max-w-2xl space-y-5">
            <fieldset disabled={!!upi} className="space-y-5">

              <div className="ff-card flat grid gap-3 sm:grid-cols-2">
                <input
                  className="ff-inp"
                  required
                  maxLength={60}
                  placeholder="Team Name"
                  value={team.teamName}
                  onChange={e => setTeam({ ...team, teamName: e.target.value })}
                />

                <input
                  className="ff-inp"
                  required
                  maxLength={60}
                  placeholder="Team Leader Name"
                  value={team.leaderName}
                  onChange={e => setTeam({ ...team, leaderName: e.target.value })}
                />

                <input
                  className="ff-inp"
                  required
                  pattern="[6-9][0-9]{9}"
                  placeholder="Leader Mobile (10 digits)"
                  value={team.leaderMobile}
                  onChange={e => setTeam({ ...team, leaderMobile: e.target.value })}
                />

                <select
                  className="ff-inp"
                  value={count}
                  onChange={e => setCount(+e.target.value as 3 | 4)}
                >
                  <option value={3}>3 Players – ₹150</option>
                  <option value={4}>4 Players – ₹200</option>
                </select>
              </div>

              {players.slice(0, count).map((p, i) => (
                <div key={i} className="ff-card grid gap-3 sm:grid-cols-3">
                  <h3 className="text-orange-500 sm:col-span-3">
                    🎮 PLAYER {i + 1}
                  </h3>

                  <input
                    className="ff-inp"
                    required
                    maxLength={60}
                    placeholder="Player Name"
                    value={p.name}
                    onChange={e => set(i, 'name', e.target.value)}
                  />

                  <input
                    className="ff-inp"
                    required
                    pattern="[0-9]{6,14}"
                    placeholder="Free Fire UID"
                    value={p.uid}
                    onChange={e => set(i, 'uid', e.target.value)}
                  />

                  <input
                    className="ff-inp"
                    required
                    maxLength={60}
                    placeholder="In-game Name"
                    value={p.ign}
                    onChange={e => set(i, 'ign', e.target.value)}
                  />
                </div>
              ))}
            </fieldset>

            {!upi && cfg.upiEnabled && cfg.razorpayEnabled && (
              <div className="flex gap-3">
                <button
                  type="button"
                  className={`ff-tab ${method === 'upi' ? 'on' : ''}`}
                  onClick={() => setMethod('upi')}
                >
                  📱 UPI QR
                </button>

                <button
                  type="button"
                  className={`ff-tab ${method === 'razorpay' ? 'on' : ''}`}
                  onClick={() => setMethod('razorpay')}
                >
                  💳 Razorpay
                </button>
              </div>
            )}

            {err && !upi && (
              <p className="rounded-xl border border-red-300 p-3 font-bold text-red-600">
                {err}
              </p>
            )}

            {!upi && (
              <button className="ff-btn w-full" disabled={busy || availability.full}>
                {availability.full
                  ? 'TOURNAMENT FULL'
                  : busy
                    ? 'Please wait…'
                    : method === 'upi'
                      ? `GENERATE UPI QR – ₹${fee}`
                      : `PAY ₹${fee} & REGISTER`}
              </button>
            )}
          </form>

          {/* UPI QR PANEL */}
          {upi && (
            <div id="pay" className="ff-card flat ff-rise mx-auto mt-6 max-w-md text-center">
              <h3 className="text-xl">SCAN & PAY</h3>
              <p className="ff-title ff-gradtext text-4xl">
                ₹{upi.amount / 100}
              </p>

              {qr && (
                <img
  src={count === 3 ? "/images/qr-150.jpeg" : "/images/qr-200.jpeg"}
  alt={`GPay QR for ₹${upi.amount / 100}`}
  className="mx-auto mt-2 rounded-xl border-2 bg-white p-2"
  width={240}
  height={240}
/>
              )}

              <p className="mt-2 text-sm">
                Pay to <b>{upi.upiId}</b> ({upi.payeeName})
              </p>

              <p className="text-sm">
                Registration ID: <b>{upi.regId}</b>
              </p>

              {upi.upiLink.startsWith('upi://') && (
                <a href={upi.upiLink} className="ff-btn ghost sm mt-3 sm:hidden">
                  Open in UPI app
                </a>
              )}

              <p className={`mt-3 font-bold ${left === 0 ? 'text-red-600' : 'text-orange-600'}`}>
                {left === 0
                  ? 'Hold expired – submit the UTR now or register again'
                  : `Slot held for ${mm}:${ss}`}
              </p>

              <form onSubmit={sendUtr} className="mt-3 space-y-3 text-left">
                <label className="text-sm">
                  After paying, enter the 12-digit UTR / reference number shown in your UPI app:
                </label>

                <input
                  className="ff-inp"
                  required
                  inputMode="numeric"
                  pattern="[0-9]{12}"
                  maxLength={12}
                  placeholder="12-digit UTR"
                  value={utr}
                  onChange={e => setUtr(e.target.value.replace(/\D/g, ''))}
                />

                {err && (
                  <p className="rounded-xl border border-red-300 p-2 font-bold text-red-600">
                    {err}
                  </p>
                )}

                <button className="ff-btn w-full" disabled={busy || utr.length !== 12}>
                  {busy ? 'Please wait…' : 'I HAVE PAID – SUBMIT UTR'}
                </button>
              </form>

              <p className="mt-3 text-xs">
                Showing a QR does not confirm payment. Your registration is confirmed only after an admin verifies your UTR.
              </p>
            </div>
          )}
        </section>

        {/* SUPPORT */}
        <section className="mt-12">
          <h2 className="ff-h2">SUPPORT</h2>

          <div className="ff-card flat mx-auto mt-5 max-w-md text-center">
            {WA || MAIL ? (
              <div className="space-y-1">
                {WA && (
                  <p>
                    💬 WhatsApp:{' '}
                    <a
                      className="font-bold underline"
                      href={`https://wa.me/${WA.replace(/\D/g, '')}`}
                    >
                      +{WA.replace(/\D/g, '')}
                    </a>
                  </p>
                )}

                {MAIL && (
                  <p>
                    ✉️ Email:{' '}
                    <a className="font-bold underline" href={`mailto:${MAIL}`}>
                      {MAIL}
                    </a>
                  </p>
                )}
              </div>
            ) : (
              <p>Support contact details will be announced by the organiser.</p>
            )}

            <p className="mt-2 text-sm">
              Payment problems? Keep your Registration ID and UTR ready.
            </p>
          </div>
        </section>

        <footer className="mt-10 text-center text-sm">
          © Summer Tournament 2026 • Free Fire is a trademark of Garena.
          This is an independent community event.
        </footer>

      </main>
    </div>
  );
}
