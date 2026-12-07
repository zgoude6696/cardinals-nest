import React, { useEffect, useState } from 'react';
import { apiRequest } from '../services/api';

const messages: Record<string, string> = {
  pending: 'Your school account is waiting for coach approval. Once approved, sign in with Google again. Your membership will be saved for future visits.',
  blocked: 'This account cannot access the team. Please contact your coach.',
  'school-only': 'Please use your school Google account ending in @corbett.k12.or.us.',
  failed: 'Google sign-in could not be completed. Please start again. If this continues, contact your coach.',
  cancelled: 'Google sign-in was cancelled. You can try again below.',
  unavailable: 'School sign-in is not configured yet. Please use your existing username and password.',
};

export default function SchoolSignIn() {
  const [enabled, setEnabled] = useState(false);
  const [message] = useState(() => messages[new URLSearchParams(window.location.search).get('google') || '']);
  useEffect(() => {
    let active = true;
    apiRequest<{ enabled: boolean }>('/auth/google/config').then(config => {
      if (active) setEnabled(config.enabled);
    }).catch(() => {});
    if (new URLSearchParams(window.location.search).has('google')) {
      const url = new URL(window.location.href);
      url.searchParams.delete('google');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    return () => { active = false; };
  }, []);
  return <div className="space-y-3 mb-6">
    {message && <p role="status" className="p-4 rounded-xl bg-slate-100 dark:bg-slate-800 text-sm text-slate-800 dark:text-slate-100">{message}</p>}
    {enabled && <>
      <a href="/api/auth/google/start" className="block text-center rounded-2xl border-2 border-slate-300 bg-white text-black p-4 font-bold hover:bg-slate-100">Sign in with Google</a>
      <p className="text-center text-xs text-slate-500">School accounts only · @corbett.k12.or.us</p>
      <p className="text-center text-xs text-slate-500">Or use your existing Nest username and password below.</p>
    </>}
  </div>;
}
