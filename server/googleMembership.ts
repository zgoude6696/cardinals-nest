import { pool } from './db';

// Separate from members: an unapproved school login has no team API access.
export async function ensureGoogleMembershipSchema() {
  await pool.query(`CREATE TABLE IF NOT EXISTS google_identities (
    subject text PRIMARY KEY,
    email text NOT NULL,
    name text NOT NULL,
    user_id integer UNIQUE REFERENCES users(id) ON DELETE SET NULL,
    blocked boolean NOT NULL DEFAULT false,
    approved_by integer REFERENCES users(id) ON DELETE SET NULL,
    approved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS google_login_attempts (
    state text PRIMARY KEY,
    expires_at timestamptz NOT NULL
  )`);
}

export const googleMembership = {
  async remember(identity: { subject: string; email: string; name: string }) {
    const { rows } = await pool.query(`INSERT INTO google_identities (subject, email, name)
      VALUES ($1, $2, $3) ON CONFLICT (subject) DO UPDATE SET email = EXCLUDED.email,
      name = EXCLUDED.name RETURNING *`, [identity.subject, identity.email, identity.name]);
    // Never change the linked member, roles, departments or approval on sign-in.
    return rows[0];
  },
  async list() {
    const { rows } = await pool.query(`SELECT subject, email, name, user_id AS "userId", blocked
      FROM google_identities ORDER BY created_at`);
    return rows;
  },
  async approve(subject: string, userId: number, coachId: number) {
    // Atomic conditional update + unique user_id prevent double linking/races.
    const { rowCount } = await pool.query(`UPDATE google_identities SET user_id = $2,
      blocked = false, approved_by = $3, approved_at = CURRENT_TIMESTAMP
      WHERE subject = $1 AND user_id IS NULL
      AND EXISTS (SELECT 1 FROM users WHERE id = $2 AND archived = false)`, [subject, userId, coachId]);
    return rowCount === 1;
  },
  async block(subject: string) {
    const { rowCount } = await pool.query(`UPDATE google_identities SET blocked = true
      WHERE subject = $1 AND user_id IS NULL`, [subject]);
    return rowCount === 1;
  },
  async start(state: string) {
    await pool.query('DELETE FROM google_login_attempts WHERE expires_at < CURRENT_TIMESTAMP');
    await pool.query(`INSERT INTO google_login_attempts VALUES ($1, CURRENT_TIMESTAMP + interval '10 minutes')`, [state]);
  },
  async consume(state: string) {
    const { rowCount } = await pool.query(`DELETE FROM google_login_attempts
      WHERE state = $1 AND expires_at > CURRENT_TIMESTAMP RETURNING state`, [state]);
    return rowCount === 1;
  },
};
