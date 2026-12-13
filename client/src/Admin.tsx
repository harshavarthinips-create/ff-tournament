import { useEffect, useState } from 'react';
import { api } from './api';

const LABEL: Record<string, string> = { paid: '✅ Paid', pending_verification: '🔎 Verify payment', awaiting_payment: '⏳ Awaiting UPI payment', created: '⏳ Razorpay not paid', rejected: '❌ Payment rejected' };

export default function Admin() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [f, setF] = useState({ email: '', password: '' });
  const [data, setData] = useState<any>(null);
  const [av, setAv] = useState<any>(null);
  const [q, setQ] = useState(''); const [pay, setPay] = useState(''); const [err, setErr] = useState('');
  const load = () => {
    api(`/admin/teams?q=${encodeURIComponent(q)}&payment=${pay}`).then(setData).catch(() => setAuthed(false));
    api('/availability').then(setAv).catch(() => {});
  };
  useEffect(() => { api('/admin/me').then(() => setAuthed(true)).catch(() => setAuthed(false)); }, []);
  useEffect(() => { if (authed) load(); }, [authed, pay]);
  if (authed === null) return null;

  const wrap = (c: React.ReactNode) => <div className="ff-page px-4 py-8"><main className="relative z-10 mx-auto max-w-6xl">{c}</main></div>;
  if (!authed) return wrap(
    <form className="ff-card flat mx-auto mt-10 max-w-sm space-y-3" onSubmit={async e => { e.preventDefault(); try { await api('/admin/login', 'POST', f); setAuthed(true); } catch (x: any) { setErr(x.message); } }}>
      <h1 className="ff-title text-2xl text-[#6d28d9]">ADMIN LOGIN</h1>
      <input className="ff-inp" type="email" placeholder="Email" onChange={e => setF({ ...f, email: e.target.value })} />
      <input className="ff-inp" type="password" placeholder="Password" onChange={e => setF({ ...f, password: e.target.value })} />
      {err && <p className="font-bold text-red-600">{err}</p>}
      <button className="ff-btn w-full">LOGIN</button>
    </form>);

  const s = data?.stats;
  const act = (p: Promise<any>) => p.then(load).catch((x: any) => alert(x.message));
  return wrap(<div className="space-y-4">
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {[['Teams', av ? `${av.registered}/${av.maximum}` : s?.teams], ['Slots left', av?.available ?? '-'], ['Players', s?.players], ['Collected', '₹' + (s?.collectedPaise || 0) / 100]].map(([k, v]) =>
        <div key={String(k)} className="ff-card flat text-center"><div className="text-violet-600">{k}</div><div className="ff-title text-2xl text-orange-500">{v}</div></div>)}
    </div>
    <div className="flex flex-wrap gap-2">
      <input className="ff-inp max-w-xs" placeholder="Search…" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => e.key === 'Enter' && load()} />
      <select className="ff-inp max-w-[14rem]" value={pay} onChange={e => setPay(e.target.value)}>
        <option value="">All</option><option value="paid">Paid</option><option value="pending_verification">Needs verification</option>
        <option value="awaiting_payment">Awaiting UPI payment</option><option value="created">Razorpay unpaid</option><option value="rejected">Rejected</option>
      </select>
      <button className="ff-btn sm" onClick={load}>Search</button>
      <a className="ff-btn sm" href="/api/admin/export.csv">CSV</a>
      <button className="ff-btn ghost sm" onClick={() => api('/admin/logout', 'POST').then(() => setAuthed(false))}>Logout</button>
    </div>
    <div className="space-y-3">{data?.teams.map((t: any) => (
      <div key={t.id} className="ff-card flat">
        <div className="flex flex-wrap justify-between gap-2"><b className="font-game">{t.team_name} <span className="text-sm text-violet-500">{t.reg_id}</span></b>
          <span>{LABEL[t.payment_status] || t.payment_status} • ₹{t.amount_paise / 100} • {t.status}</span></div>
        <p className="text-sm text-violet-700">{t.leader_name} • {t.leader_mobile} • txn/UTR: <b>{t.payment_id || '—'}</b></p>
        <ul className="text-sm">{t.players.map((p: any) => <li key={p.uid}>{p.name} — {p.uid} — {p.ign}</li>)}</ul>
        <div className="mt-2 flex flex-wrap gap-2">
          {t.payment_status === 'pending_verification' && <>
            <button className="ff-btn sm" onClick={() => confirm(`Confirm you saw ₹${t.amount_paise / 100} with UTR ${t.payment_id} in your bank?`) && act(api(`/admin/teams/${t.id}/verify-payment`, 'POST', { action: 'verify' }))}>Verify payment</button>
            <button className="ff-btn ghost sm" onClick={() => act(api(`/admin/teams/${t.id}/verify-payment`, 'POST', { action: 'reject' }))}>Reject payment</button></>}
          <button className="ff-btn ghost sm" onClick={() => act(api(`/admin/teams/${t.id}/status`, 'PATCH', { status: 'approved' }))}>Approve</button>
          <button className="ff-btn ghost sm" onClick={() => act(api(`/admin/teams/${t.id}/status`, 'PATCH', { status: 'rejected' }))}>Reject team</button>
          <button className="ff-btn ghost sm" onClick={() => confirm('Delete team?') && act(api(`/admin/teams/${t.id}`, 'DELETE'))}>Delete</button>
        </div></div>))}</div>
  </div>);
}
