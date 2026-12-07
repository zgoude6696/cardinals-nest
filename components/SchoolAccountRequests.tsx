import React, { useEffect, useState } from 'react';
import { apiRequest } from '../services/api';
import type { User } from '../types';

type SchoolAccount = { subject: string; email: string; name: string; userId: number | null; blocked: boolean };
export default function SchoolAccountRequests({ users }: { users: User[] }) {
  const [accounts, setAccounts] = useState<SchoolAccount[]>([]);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function refresh() {
    setError('');
    try { setAccounts(await apiRequest<SchoolAccount[]>('/auth/google/memberships')); }
    catch (e) { setError((e as Error).message); }
  }
  useEffect(() => { void refresh(); }, []);
  async function act(account: SchoolAccount, action: 'approve' | 'block') {
    setBusy(true); setError('');
    try {
      await apiRequest(`/auth/google/memberships/${encodeURIComponent(account.subject)}/${action}`, {
        method: 'POST', body: JSON.stringify(action === 'approve' ? { userId: Number(choices[account.subject]) } : {}),
      });
      await refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="rounded-2xl border border-slate-200 dark:border-slate-700 p-5 space-y-3">
    <div className="flex justify-between items-center gap-3">
      <h2 className="font-bold">School Google accounts</h2>
      <button type="button" disabled={busy} onClick={refresh} className="text-sm underline disabled:opacity-50">Refresh requests</button>
    </div>
    <p className="text-sm text-slate-500">Verify the student's identity, then link their school account to their member record. For a new student, add a member using the team controls first and assign their roles. Linking keeps their existing attendance, certifications and roles.</p>
    {error && <p role="alert" className="text-red-600">{error}</p>}
    {accounts.length === 0 && !error && <p className="text-sm text-slate-500">No school sign-in requests yet.</p>}
    {accounts.map(account => <div key={account.subject} className="border-t border-slate-200 dark:border-slate-700 pt-3 space-y-2">
      <p className="text-sm break-words"><strong>{account.name}</strong> · {account.email}</p>
      {account.userId ? <p className="text-sm text-slate-500">Linked to {users.find(user => String(user.id) === String(account.userId))?.name || 'member'} — membership saved. Manage roles or deactivate access in the member controls.</p> : <>
        {account.blocked && <p className="text-sm text-red-600">Request declined. A coach can still link it after verifying the member.</p>}
        <div className="flex flex-wrap gap-2">
          <select aria-label={`Member for ${account.email}`} value={choices[account.subject] || ''} onChange={e => setChoices({ ...choices, [account.subject]: e.target.value })} className="max-w-full rounded-lg border p-2 text-black bg-white">
            <option value="">Choose member record…</option>
            {users.filter(user => !user.archived && !accounts.some(a => String(a.userId) === String(user.id))).map(user => <option key={user.id} value={user.id}>{user.name} ({user.username})</option>)}
          </select>
          <button type="button" disabled={busy || !choices[account.subject]} onClick={() => act(account, 'approve')} className="bg-teamColor text-white px-3 py-2 rounded-lg disabled:opacity-50">Approve and link</button>
          {!account.blocked && <button type="button" disabled={busy} onClick={() => act(account, 'block')} className="border px-3 py-2 rounded-lg disabled:opacity-50">Decline</button>}
        </div>
      </>}
    </div>)}
  </section>;
}
