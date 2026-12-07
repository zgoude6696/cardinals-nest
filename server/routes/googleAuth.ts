import { Router } from 'express';
import { OAuth2Client, CodeChallengeMethod, type TokenPayload } from 'google-auth-library';
import { randomBytes, createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { googleMembership } from '../googleMembership';
import { storage } from '../storage';
import { requireRoles } from '../middleware/auth';
import { SESSION_SECRET, SESSION_COOKIE, signSession, sessionCookieOptions } from '../security';

export const SCHOOL_DOMAIN = 'corbett.k12.or.us';
const FLOW_COOKIE = 'nest_google_flow';
const flowCookieOptions = () => ({ ...sessionCookieOptions(), path: '/api/auth/google', maxAge: 600_000 });

export function googleConfig() {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI } = process.env;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REDIRECT_URI) return null;
  try {
    const url = new URL(GOOGLE_REDIRECT_URI);
    if (url.pathname !== '/api/auth/google/callback' || url.search || url.hash || url.username || url.password) return null;
    if (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) return null;
  } catch { return null; }
  return { clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET, redirectUri: GOOGLE_REDIRECT_URI };
}

/** Called only after Google's library verifies signature, issuer, audience and expiry. */
export function schoolIdentity(payload: TokenPayload | undefined, nonce: string) {
  if (!payload || payload.hd !== SCHOOL_DOMAIN || payload.email_verified !== true ||
      !payload.email?.toLowerCase().endsWith(`@${SCHOOL_DOMAIN}`) || !payload.sub ||
      (payload as TokenPayload & { nonce?: string }).nonce !== nonce) {
    throw new Error('School identity required');
  }
  return { subject: payload.sub, email: payload.email.toLowerCase(), name: payload.name || payload.email };
}

const router = Router();
router.use('/auth/google', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});
router.get('/auth/google/config', (_req, res) => res.json({ enabled: !!googleConfig(), domain: SCHOOL_DOMAIN }));
router.get('/auth/google/start', async (_req, res) => {
  const config = googleConfig();
  if (!config) return res.redirect('/?google=unavailable');
  try {
    const client = new OAuth2Client(config);
    const state = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    await googleMembership.start(state);
    res.cookie(FLOW_COOKIE, jwt.sign({ purpose: 'google-login', state, nonce, verifier }, SESSION_SECRET, { expiresIn: '10m' }), flowCookieOptions());
    res.redirect(client.generateAuthUrl({
      scope: ['openid', 'email', 'profile'], state, nonce,
      hd: SCHOOL_DOMAIN, prompt: 'select_account',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: CodeChallengeMethod.S256,
    }));
  } catch { res.redirect('/?google=unavailable'); }
});
router.get('/auth/google/callback', async (req, res) => {
  const config = googleConfig();
  res.clearCookie(FLOW_COOKIE, { ...flowCookieOptions(), maxAge: undefined });
  if (!config) return res.redirect('/?google=unavailable');
  try {
    const flow = jwt.verify(req.cookies?.[FLOW_COOKIE] || '', SESSION_SECRET) as jwt.JwtPayload;
    if (flow.purpose !== 'google-login' || typeof flow.state !== 'string' || flow.state !== req.query.state ||
        typeof flow.nonce !== 'string' || typeof flow.verifier !== 'string' || !await googleMembership.consume(flow.state)) {
      return res.redirect('/?google=failed');
    }
    if (req.query.error) return res.redirect('/?google=cancelled');
    if (typeof req.query.code !== 'string') return res.redirect('/?google=failed');
    const client = new OAuth2Client(config);
    const { tokens } = await client.getToken({ code: req.query.code, codeVerifier: flow.verifier, redirect_uri: config.redirectUri });
    if (!tokens.id_token) return res.redirect('/?google=failed');
    const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: config.clientId });
    let identity;
    try { identity = schoolIdentity(ticket.getPayload(), flow.nonce); }
    catch { return res.redirect('/?google=school-only'); }
    const link = await googleMembership.remember(identity);
    if (link.blocked) return res.redirect('/?google=blocked');
    if (!link.user_id) return res.redirect('/?google=pending');
    const user = await storage.getUser(link.user_id);
    if (!user || user.archived) return res.redirect('/?google=blocked');
    res.cookie(SESSION_COOKIE, signSession({ kind: 'member', userId: user.id, roles: user.roles || [] }), sessionCookieOptions());
    return res.redirect('/');
  } catch {
    // OAuth/DB exceptions may contain tokens or account details. Never log them.
    return res.redirect('/?google=failed');
  }
});
router.get('/auth/google/memberships', requireRoles('Coach'), async (_req, res) => {
  try { res.json(await googleMembership.list()); }
  catch { res.status(503).json({ error: 'School account requests are unavailable. Try again.' }); }
});
router.post('/auth/google/memberships/:subject/approve', requireRoles('Coach'), async (req, res) => {
  if (!Number.isSafeInteger(req.body.userId) || req.body.userId < 1) return res.status(400).json({ error: 'Select an existing member.' });
  try {
    if (!await googleMembership.approve(String(req.params.subject), req.body.userId, req.userId!)) {
      return res.status(409).json({ error: 'Request already linked or member unavailable. Refresh and try again.' });
    }
    res.json({ ok: true });
  } catch { res.status(409).json({ error: 'This member may already have a school account. Refresh and check the list.' }); }
});
router.post('/auth/google/memberships/:subject/block', requireRoles('Coach'), async (req, res) => {
  try {
    if (!await googleMembership.block(String(req.params.subject))) return res.status(409).json({ error: 'Request already linked or unavailable.' });
    res.json({ ok: true });
  } catch { res.status(503).json({ error: 'Could not decline this request. Try again.' }); }
});
export default router;
