# School Google sign-in

Google sign-in is restricted to Google Workspace accounts with the verified hosted domain `corbett.k12.or.us` and a verified email at that domain. A Google account merely using a school-looking email is insufficient. Personal Gmail accounts are rejected. Existing Nest password login and scouting guest PINs remain available as separate access methods.

## Member experience

1. Click **Sign in with Google** and select the school account.
2. The first successful school sign-in creates a request, with no access to team data yet.
3. A coach opens **Team → School Google accounts**, verifies the person's identity and links the request to their existing member record. If the person is new, first use the existing add-member/import controls to create their record and assign roles/departments. The current member form still requires a password; use a strong unique value, not a shared team password. Google users do not need that password for Google sign-in.
4. The member signs in with Google again. Future visits reuse the saved membership; approval and role assignment do not repeat.

Link existing members carefully: matching display names or email addresses alone never automatically links accounts. Each member can have only one Google account. Requests can be declined, then approved later if a coach verifies them. Linked accounts cannot be reassigned through this UI; a mistaken link requires a deliberate administrator correction. Archive a member immediately to disable both Google and existing password sessions.

Roles, departments, attendance and certifications continue to use the existing `users.id`. Google identities use Google's permanent `sub` identifier, so an email rename does not create another member. A deleted/recreated Google account has a different identifier and needs review. Changing roles or archiving a member takes effect on their next API request, even with an older login cookie. A page reload may be needed to update visible controls.

## One-time Google and Render setup

Nothing is enabled until all three server environment variables are configured:

| Variable | Value |
| --- | --- |
| `GOOGLE_CLIENT_ID` | Web application OAuth client ID from Google Cloud |
| `GOOGLE_CLIENT_SECRET` | Its client secret, saved privately in Render environment settings |
| `GOOGLE_REDIRECT_URI` | `https://nest.team6696.org/api/auth/google/callback` |

Use a school-owned Google Cloud project if available. Configure Google Auth Platform's app branding/consent and create an OAuth client of type **Web application**. Register the exact redirect URI above. Use an Internal audience when the project belongs to the school's Google Workspace organization and that option is available. Otherwise arrange the appropriate test/publishing access with the school's Google administrator; the app still enforces the school domain server-side. District app-access restrictions may require the tech director to approve the OAuth client. Only basic identity (`openid email profile`) is requested; no Gmail, Drive, or Calendar access.

Store credentials only in the server environment, never in Git, a `VITE_` variable, a screenshot, or chat. Keep the existing `SESSION_SECRET` and `DATABASE_URL`. Google setup does not replace the database.

After approval to publish this branch, deploy it and configure those variables. The login button is hidden until configuration is present and valid. For local testing, use a separate development client with an exact localhost callback such as `http://localhost:5173/api/auth/google/callback`; plain HTTP is allowed only for localhost outside production. Always start and finish login on the same hostname.

## Persistence and rollout

Two additive tables, `google_identities` and `google_login_attempts`, are created idempotently at boot before serving traffic. Existing user records are not migrated or overwritten. Pending accounts do not receive member sessions. State is bound to an HTTP-only signed cookie, expires in ten minutes and is consumed once in PostgreSQL. OAuth uses PKCE and nonce checking; Google's official library verifies ID-token signatures, issuer, audience and expiry. Access/refresh tokens are not stored.

Back up the PostgreSQL database before production rollout and retain a working coach password as a fallback. Membership persists across logouts, server restarts and deployments **as long as that database is retained**. Replacing/deleting the database, including expiration of a free database, loses memberships and team records unless restored from backup. SSO does not provide a separate backup.

Rollback: remove the Google environment variables to hide/disable Google login while keeping password access and all saved links. Archiving disables all sessions for that member. Removing Google configuration alone does not revoke already-issued member sessions.

## Validation

- `npm run build`
- Existing `server/*.test.ts` and `shared/branding.test.ts` tests.
- `SSO_TEST_DATABASE_URL=postgresql://...@127.0.0.1:PORT/TEST_DB npx tsx server/googleAuth.test.ts`

The SSO integration test creates and removes its own isolated schema in a disposable local PostgreSQL database. It exercises real persistence and HTTP authorization, with Google exchange/verification mocked. It covers allowed domains, verified email, nonce/state/replay/expiry, pending access, coach-only approval, concurrent links, stable membership after email changes, attendance/certification retention, role updates and deactivation.

Manual pre-release checks still required with a real Google client:

- School account completes consent, creates one request, then signs in after coach approval.
- Personal Gmail is rejected; cancelled consent returns a helpful message.
- Returning member keeps roles, attendance and certifications after logout and redeployment.
- Google domain/account restrictions imposed by district policy are satisfied.
- Password coach access and guest scouting remain usable.

Official reference: https://developers.google.com/identity/openid-connect/openid-connect
