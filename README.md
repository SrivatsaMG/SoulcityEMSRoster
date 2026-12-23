# Soulcity EMS RP roster

For a plain-language guide to every page and staff action, see [ROSTER_TOOL_GUIDE.md](./ROSTER_TOOL_GUIDE.md).

A self-hosted Soulcity EMS roster with search, filters, responder profiles, server-managed Discord sign-in through Supabase Auth, and a role-restricted admin editor.

Roster records, access roles, and permissions are stored in Supabase. The app does not currently provide local JSON fallback storage; configure Supabase credentials for roster and access data.

## Run locally

Requires Node.js 20 or newer. From this folder:

```powershell
npm install
npm start
```

Open `http://localhost:3000`.

The local JSON starter roster is fictional; replace it with approved community records before public use. A newly created Supabase table starts empty.

## Deploy to Vercel

1. Import the GitHub repository into Vercel. The included [`vercel.json`](./vercel.json) configures the public assets and routes API requests to a Node.js serverless function.
2. In **Project Settings → Environment Variables**, add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DISCORD_GUILD_ID`, `DISCORD_ADMIN_ROLE_ID`, `DISCORD_LOA_WEBHOOK_URL`, and a strong random `CRON_SECRET`. Set `DISCORD_LOA_NOTIFY_ROLE_IDS` to a comma-separated list of Discord role IDs to ping for extension approvals and LOA end notices. For a separate HR channel for one-day-before LOA reminders, set `DISCORD_LOA_REMINDER_WEBHOOK_URL` and `DISCORD_LOA_REMINDER_ROLE_IDS` (comma-separated HR role IDs). If the reminder settings are omitted, reminders use the standard LOA webhook and notification roles. Set `DISCORD_ROSTER_CHANGE_WEBHOOK_URL` to a separate webhook URL for roster change logs. For optional roster caching, also add Upstash's `KV_REST_API_URL` and `KV_REST_API_TOKEN`. Use the same values as the local `.env`; keep secrets private.
3. Run [`supabase/schema.sql`](./supabase/schema.sql) in the Supabase SQL Editor if you have not already created the roster table.
4. Add your production Vercel domain to Supabase **Authentication → URL Configuration → Redirect URLs**. Set `PUBLIC_BASE_URL` in Vercel only if you need to override the production domain Vercel detects.
5. Redeploy after setting the environment variables.
   - Use the **publishable/anon** key for `SUPABASE_ANON_KEY`. It remains server-side; never set `sb_secret_*` as the anon key.

Vercel's filesystem is not persistent, so roster reads and edits require the Supabase database configuration above. Without it, the API returns a configuration error instead of attempting to save changes to temporary serverless storage.

The optional `DISCORD_ROSTER_CHANGE_WEBHOOK_URL` receives human-readable before/after logs for member creation, edits, removal, department moves, roster imports, and LOA/resignation status changes. Configure it for a private staff channel because logs include roster fields and internal notes.

Upstash Redis is optional. When `KV_REST_API_URL` and `KV_REST_API_TOKEN` are configured, the public `/api/roster` response is cached for 30 seconds and invalidated after roster writes. The cache excludes Discord IDs and internal notes; LOA requests, access permissions, and roster views that include internal notes are not cached. If Redis is unavailable, the server logs the cache failure and reads from Supabase as usual.

## Configure Supabase

1. Create a Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql) in the Supabase SQL Editor.
2. In **Authentication → Providers → Discord**, enable Discord and enter the Discord application's client ID and secret.
3. Add Supabase's displayed Discord callback URL to the Discord application's OAuth2 redirect URLs.
4. In **Authentication → URL Configuration**, allow `http://localhost:3000/api/auth/callback` for local development and `https://your-domain/api/auth/callback` in production.
5. Copy `.env.example` to `.env` and set:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - Optional: `KV_REST_API_URL` and `KV_REST_API_TOKEN`
   - `DISCORD_GUILD_ID`
   - `DISCORD_ADMIN_ROLE_ID`
6. Restart the server.

The Discord client credentials belong in the Supabase Auth provider settings. The Supabase service-role and publishable/anon keys stay server-side and are never sent to the browser. OAuth uses a server-managed PKCE flow and an encrypted, `HttpOnly`, `SameSite=Lax` session cookie; API writes require same-origin requests.

Discord user ID `1102116373703954513` is the built-in super administrator. This account receives edit, delete, role-management, Google Sheet sync, internal-note, and unrestricted permissions. Configure `SUPER_ADMIN_DISCORD_ID` to change this owner if needed.

Anyone can sign in with Discord. Only users with the configured Discord role in the configured server can edit roster records. When role IDs are configured, the server requests Discord's `identify` and `guilds.members.read` scopes and verifies that the provider token belongs to the authenticated Supabase user. Role checks are cached for at most one minute.

The table has row-level security enabled and no browser-facing policies. All database reads and writes go through the Node server using the service-role key. Keep actual IDs and keys only in the ignored local `.env`; `.env.example` contains blanks.

## Storage

Supabase Storage is not currently needed: the app has no user-uploaded images or documents. The Soulcity logo is a static local asset.

## API

- `GET /api/roster` — public roster and status totals
- `GET /api/me` — current Supabase sign-in, role, and storage status
- `POST /api/roster` — add a responder (authorized Discord role)
- `PATCH /api/roster/:id` — update a responder (authorized Discord role)
- `DELETE /api/roster/:id` — remove a responder (authorized Discord role)
- `PATCH /api/loa/:id` — approve/reject requests or extension requests, request an approved LOA extension, or let its applicant end it
- `POST /api/sheet-sync` — secret-authenticated Google Sheets bridge for roster changes

## Google Sheets two-way sync

The repository includes [scripts/google-sheet-sync.gs](./scripts/google-sheet-sync.gs). It is an Apps Script bridge for the Sheet:

1. Open the Sheet and choose **Extensions → Apps Script**.
2. Replace the script with the contents of `scripts/google-sheet-sync.gs`.
3. In Apps Script, open **Project Settings → Script properties** and add:
   - `ROSTER_SITE_URL` = `https://soulcityemsroster.vercel.app`
   - `SHEET_SYNC_SECRET` = a long random secret
   - `ROSTER_TAB` = `Roster`
4. Deploy **New deployment → Web app**:
   - Execute as: yourself
   - Who has access: anyone
5. Copy the deployed web-app URL into Vercel as `GOOGLE_SHEET_SYNC_URL`.
6. Set the same random value in Vercel as `GOOGLE_SHEET_SYNC_SECRET`.
7. Redeploy the website.

Use these exact Sheet headers: `ID`, `Name`, `Department`, `Rank`, `Rank order`, `Assignment`, `Unit ID`, `Status`, `Shift`, `Certifications`, `Joined date`, `Discord ID`, `Notes`.

Supabase is the only live roster and access-permissions store. Google Sheets is not used for ongoing synchronization.

Super administrators can run the one-time Sheet migration through `POST /api/roster/migrate-sheet`. Set `GOOGLE_SHEET_SYNC_URL` and `GOOGLE_SHEET_SYNC_SECRET` only for this migration, then remove them afterward.

## Access control page

Discord user ID `1102116373703954513` is the super administrator. After signing in, open `/access` to grant other Discord users:

- Edit roster
- Delete roster entries
- Manage staff roles
- Sync Google Sheet
- View internal notes

Each user's direct permissions and assigned role IDs are stored in `access_permissions`; role names and their permission sets are stored in `access_roles`. Super administrators can delegate **Manage access** and **Manage requests** to selected users from this page. Users granted **Manage access** can create, rename, and delete access roles; these actions are checked by the API and recorded in the audit log. Both permissions are checked by the API. A role must include **Edit roster** to allow editing responder records. Remove a user's access row or unassign/delete a role to revoke that access. These features require Supabase; `data/access.json` is not used by the current server.

For an existing Supabase project, run the additive [`supabase/access-permissions-migration.sql`](./supabase/access-permissions-migration.sql) in the Supabase SQL Editor. It adds the role-assignment column/table and permissions without touching roster records. `supabase/schema.sql` is for the full initial setup and includes unrelated roster changes.

LOA and resignation webhooks include a clickable link to the request page and tag the approving Discord user under **Approved By**. Applicants cannot submit another LOA while they have a pending or approved LOA. A resignation can only be submitted once until a request manager uses **Reinitiate resignation** on the applicant's latest request; this preserves request history and unlocks one new submission. An applicant can request an extension for their own approved LOA from `/loa`; request managers can also submit extension requests. Extensions remain pending until another request manager approves or rejects them, and do not change the active end date until approved. The team is notified through the LOA webhook, with optional role mentions. Vercel runs the secured `/api/loa/reminders` cron daily at 08:00 UTC: it sends a role-tagged notice to HR one day before the end date (using the dedicated reminder webhook and HR role IDs when configured), automatically ends approved LOAs on their end date, restores the staff member's prior status, and posts the ended notice. Set `CRON_SECRET`, `DISCORD_LOA_WEBHOOK_URL`, and optional comma-separated `DISCORD_LOA_NOTIFY_ROLE_IDS` in Vercel; use `DISCORD_LOA_REMINDER_WEBHOOK_URL` and `DISCORD_LOA_REMINDER_ROLE_IDS` for a separate HR reminder channel. To DM applicants their approval/rejection decision as well, set the optional server-side `DISCORD_BOT_TOKEN`; the bot must be allowed to create/send DMs.

The migration also creates the append-only `access_audit_logs` table. The Access Control page records role creation/update/deletion and user access grant/update/removal with actor, timestamp, and before/after state. Access managers can view the 200 most recent entries; all entries remain stored in Supabase.

For an existing deployment, also run [`supabase/loa-lifecycle-migration.sql`](./supabase/loa-lifecycle-migration.sql) to enable LOA ending, extensions, and the single-date resignation format, then run [`supabase/loa-notification-migration.sql`](./supabase/loa-notification-migration.sql) to add delivery tracking for scheduled notices and team-reviewed extension requests, and finally run [`supabase/loa-duplicate-prevention-migration.sql`](./supabase/loa-duplicate-prevention-migration.sql) to allow the team-managed resignation reinitiation state.

## Tests

```powershell
npm test
```
