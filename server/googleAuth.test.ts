// Real PostgreSQL persistence + HTTP route tests; Google token exchange is mocked.
// Run only against a disposable local DB: SSO_TEST_DATABASE_URL=... npx tsx server/googleAuth.test.ts
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import { OAuth2Client } from 'google-auth-library';

const testUrl = process.env.SSO_TEST_DATABASE_URL;
if (!testUrl) throw new Error('SSO_TEST_DATABASE_URL must point to a disposable local PostgreSQL database');
const url = new URL(testUrl);
assert.ok(['localhost', '127.0.0.1'].includes(url.hostname), 'Local test database required');
const schema = `sso_test_${Date.now()}`;
const admin = new pg.Pool({ connectionString: testUrl });
await admin.query(`CREATE SCHEMA ${schema}`);
url.searchParams.set('options', `-c search_path=${schema}`);
process.env.DATABASE_URL = url.toString();
process.env.SESSION_SECRET = 'test-only-secret-not-a-real-session';
process.env.GOOGLE_CLIENT_ID = 'test.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'test-only';
process.env.GOOGLE_REDIRECT_URI = 'http://localhost:5000/api/auth/google/callback';
const { pool } = await import('./db');
const { storage } = await import('./storage');
const { googleMembership, ensureGoogleMembershipSchema } = await import('./googleMembership');
const { default: router, schoolIdentity, googleConfig } = await import('./routes/googleAuth');
const { authenticate } = await import('./middleware/auth');
const { signSession, SESSION_COOKIE } = await import('./security');

await pool.query(`CREATE TABLE users (id serial PRIMARY KEY, username text UNIQUE NOT NULL,
  name text NOT NULL, roles jsonb NOT NULL DEFAULT '[]', departments jsonb NOT NULL DEFAULT '[]', archived boolean NOT NULL DEFAULT false)`);
await pool.query(`INSERT INTO users(username,name,roles,departments) VALUES
  ('coach','Coach','["Coach"]','[]'), ('alex','Alex','["Team Captain","Trainer"]','["Mechanical"]'),
  ('sam','Sam','["Team Member"]','[]')`);
await pool.query(`CREATE TABLE attendance (user_id integer REFERENCES users(id), hours integer);
 INSERT INTO attendance VALUES (2, 42);
 CREATE TABLE certifications (user_id integer REFERENCES users(id), level integer);
 INSERT INTO certifications VALUES (2, 3)`);
storage.getUser = async id => (await pool.query('SELECT * FROM users WHERE id = $1', [id])).rows[0];
await ensureGoogleMembershipSchema();
await ensureGoogleMembershipSchema(); // Idempotent migration.
let payload: any;
let nonce = '';
let failVerification = false;
const originalGetToken = OAuth2Client.prototype.getToken;
const originalVerify = OAuth2Client.prototype.verifyIdToken;
OAuth2Client.prototype.getToken = (async (options: any) => {
  assert.ok(options.codeVerifier, 'PKCE verifier passed');
  assert.equal(options.redirect_uri, process.env.GOOGLE_REDIRECT_URI);
  return { tokens: { id_token: 'fake-signed-google-token' } };
}) as any;
OAuth2Client.prototype.verifyIdToken = (async (options: any) => {
  assert.equal(options.audience, process.env.GOOGLE_CLIENT_ID);
  if (failVerification) throw new Error('invalid signature/issuer/expiry');
  return { getPayload: () => ({ ...payload, nonce: payload.nonce ?? nonce }) };
}) as any;
const app = express();
app.use(cookieParser(), express.json());
app.use('/api', authenticate, router);
app.get('/api/private', (req, res) => res.json({ id: req.userId, roles: req.userRoles }));
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const coachCookie = `${SESSION_COOKIE}=${signSession({ kind: 'member', userId: 1, roles: ['Coach'] })}`;
const captainCookie = `${SESSION_COOKIE}=${signSession({ kind: 'member', userId: 2, roles: ['Coach'] })}`; // Deliberately stale/escalated snapshot.
async function request(path: string, cookie = '', body?: object) {
  return fetch(base + '/api' + path, { redirect: 'manual', method: body ? 'POST' : 'GET',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
}
async function start() {
  const response = await request('/auth/google/start');
  const location = new URL(response.headers.get('location')!);
  assert.equal(location.hostname, 'accounts.google.com');
  assert.equal(location.searchParams.get('hd'), 'corbett.k12.or.us');
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  const flow = jwt.decode(decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1))) as jwt.JwtPayload;
  nonce = flow.nonce;
  return { cookie, state: location.searchParams.get('state')! };
}
async function login(claims: any) {
  payload = claims;
  const flow = await start();
  return request(`/auth/google/callback?code=test&state=${flow.state}`, flow.cookie);
}
const school = { sub: 'google-alex', email: 'alex@corbett.k12.or.us', email_verified: true, hd: 'corbett.k12.or.us', name: 'Alex' };
try {
  assert.ok(googleConfig());
  assert.throws(() => schoolIdentity({ ...school, nonce: 'wrong' } as any, 'right'));
  assert.equal((await request('/auth/google/memberships')).status, 401);
  assert.equal((await request('/auth/google/memberships', captainCookie)).status, 403, 'Current roles override old JWT roles');
  assert.equal((await request('/auth/google/memberships/google-alex/approve', captainCookie, { userId: 2 })).status, 403);
  for (const claims of [
    { ...school, hd: undefined }, { ...school, hd: 'other.edu' },
    { ...school, email: 'alex@gmail.com' }, { ...school, email_verified: false },
    { ...school, email: 'alex@evilcorbett.k12.or.us' }, { ...school, nonce: 'wrong' },
  ]) assert.equal((await login(claims)).headers.get('location'), '/?google=school-only');
  failVerification = true;
  assert.equal((await login(school)).headers.get('location'), '/?google=failed');
  failVerification = false;
  assert.equal((await googleMembership.list()).length, 0, 'Rejected tokens cannot create requests');
  payload = school;
  const flow = await start();
  assert.equal((await request(`/auth/google/callback?code=test&state=wrong`, flow.cookie)).headers.get('location'), '/?google=failed');
  assert.equal((await request(`/auth/google/callback?code=test&state=${flow.state}`)).headers.get('location'), '/?google=failed');
  const pending = await request(`/auth/google/callback?code=test&state=${flow.state}`, flow.cookie);
  assert.equal(pending.headers.get('location'), '/?google=pending');
  assert.ok(!pending.headers.get('set-cookie')?.includes(SESSION_COOKIE), 'Pending users get no member session');
  assert.equal((await request(`/auth/google/callback?code=test&state=${flow.state}`, flow.cookie)).headers.get('location'), '/?google=failed', 'Callback is single use');
  assert.equal((await request('/private')).status, 401);
  const expired = await start();
  await pool.query(`UPDATE google_login_attempts SET expires_at = CURRENT_TIMESTAMP - interval '1 minute' WHERE state=$1`, [expired.state]);
  assert.equal((await request(`/auth/google/callback?code=test&state=${expired.state}`, expired.cookie)).headers.get('location'), '/?google=failed');
  assert.equal((await request('/auth/google/memberships/google-alex/approve', coachCookie, { userId: 999 })).status, 409);
  assert.equal((await request('/auth/google/memberships/google-alex/approve', coachCookie, { userId: 2 })).status, 200);
  assert.equal((await request('/auth/google/memberships/google-alex/approve', coachCookie, { userId: 3 })).status, 409, 'Cannot overwrite link');
  for (let i = 0; i < 3; i++) {
    const response = await login({ ...school, email: 'alex.renamed@corbett.k12.or.us' });
    assert.equal(response.headers.get('location'), '/');
    const session = response.headers.getSetCookie().find(c => c.startsWith(SESSION_COOKIE + '='))!.split(';')[0];
    const me = await (await request('/private', session)).json();
    assert.equal(me.id, 2);
    assert.deepEqual(me.roles, ['Team Captain', 'Trainer']);
  }
  assert.equal((await googleMembership.list()).length, 1, 'Repeated sign-ins/changed email keep one identity');
  assert.equal((await pool.query('SELECT COUNT(*)::int n FROM users')).rows[0].n, 3, 'No duplicate member created');
  assert.equal((await pool.query('SELECT hours FROM attendance WHERE user_id=2')).rows[0].hours, 42);
  assert.equal((await pool.query('SELECT level FROM certifications WHERE user_id=2')).rows[0].level, 3);
  assert.deepEqual((await storage.getUser(2))!.departments, ['Mechanical']);
  await googleMembership.remember({ subject: 'second-id', email: school.email, name: 'Other' });
  assert.equal((await request('/auth/google/memberships/second-id/approve', coachCookie, { userId: 2 })).status, 409, 'One Google identity per member');
  assert.equal((await request('/auth/google/memberships/second-id/block', coachCookie, {})).status, 200);
  assert.equal((await login({ ...school, sub: 'second-id' })).headers.get('location'), '/?google=blocked');
  await pool.query("UPDATE users SET roles='[\"Team Member\"]' WHERE id=2");
  assert.deepEqual((await (await request('/private', captainCookie)).json()).roles, ['Team Member']);
  await pool.query('UPDATE users SET archived=true WHERE id=2');
  assert.equal((await login(school)).headers.get('location'), '/?google=blocked');
  assert.equal((await request('/private', captainCookie)).status, 403, 'Archiving invalidates existing session');
  await googleMembership.remember({ subject: 'race-a', email: 'a@corbett.k12.or.us', name: 'A' });
  await googleMembership.remember({ subject: 'race-b', email: 'b@corbett.k12.or.us', name: 'B' });
  const race = await Promise.allSettled([googleMembership.approve('race-a', 3, 1), googleMembership.approve('race-b', 3, 1)]);
  assert.equal(race.filter(r => r.status === 'fulfilled' && r.value).length, 1, 'Concurrent links have a single winner');
  delete process.env.GOOGLE_CLIENT_SECRET;
  assert.equal((await (await request('/auth/google/config')).json()).enabled, false);
  assert.equal((await request('/auth/google/start')).headers.get('location'), '/?google=unavailable');
  console.log('PASS: school-only Google auth, state/nonce/PKCE, pending approval, coach-only linking, concurrency, persistent records, role updates and deactivation');
} finally {
  OAuth2Client.prototype.getToken = originalGetToken;
  OAuth2Client.prototype.verifyIdToken = originalVerify;
  server.close();
  await pool.end();
  await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin.end();
}
