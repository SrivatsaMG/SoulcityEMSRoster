# Soulcity EMS RP roster

A self-hosted Soulcity EMS roster with search, filters, responder profiles, Discord sign-in through Supabase Auth, and a role-restricted admin editor.

The Supabase database stores roster records when configured. Without Supabase database credentials, the app uses the local JSON file at `data/roster.json` for development.

## Run locally

Requires Node.js 20 or newer. From this folder:

```powershell
npm install
npm start
```

Open `http://localhost:3000`.

The local JSON starter roster is fictional; replace it with approved community records before public use. A newly created Supabase table starts empty.

## Deploy to Vercel

1. Import the GitHub repository into Vercel. The included [`vercel.json`](./vercel.json) builds the Supabase browser SDK into `public/` and routes API requests to a Node.js serverless function.
2. In **Project Settings → Environment Variables**, add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DISCORD_GUILD_ID`, and `DISCORD_ADMIN_ROLE_ID`. Use the same values as the local `.env`; keep the service-role key private.
3. Run [`supabase/schema.sql`](./supabase/schema.sql) in the Supabase SQL Editor if you have not already created the roster table.
4. Add your production Vercel domain to Supabase **Authentication → URL Configuration → Redirect URLs**. Set `PUBLIC_BASE_URL` in Vercel only if you need to override the production domain Vercel detects.
5. Redeploy after setting the environment variables.
   - Use the **publishable/anon** key for `SUPABASE_ANON_KEY`. Never use `sb_secret_*` or a service-role key in this browser variable.

Vercel's filesystem is not persistent, so roster reads and edits require the Supabase database configuration above. Without it, the API returns a configuration error instead of attempting to save changes to temporary serverless storage.

## Configure Supabase

1. Create a Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql) in the Supabase SQL Editor.
2. In **Authentication → Providers → Discord**, enable Discord and enter the Discord application's client ID and secret.
3. Add Supabase's displayed Discord callback URL to the Discord application's OAuth2 redirect URLs.
4. In **Authentication → URL Configuration**, allow `http://localhost:3000` for local development and add the production site URL when deploying.
5. Copy `.env.example` to `.env` and set:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `DISCORD_GUILD_ID`
   - `DISCORD_ADMIN_ROLE_ID`
6. Restart the server.

The Discord client credentials belong in the Supabase Auth provider settings. The Supabase service-role key must stay server-side; it is never sent to the browser. The anonymous key is public and is used by Supabase Auth in the browser.

Discord user ID `1102116373703954513` is the built-in super administrator. This account receives edit, delete, role-management, Google Sheet sync, internal-note, and unrestricted permissions. Configure `SUPER_ADMIN_DISCORD_ID` to change this owner if needed.

Anyone can sign in with Discord. Only users with the configured Discord role in the configured server can edit roster records. When role IDs are configured, the app requests Discord's `identify` and `guilds.members.read` scopes and verifies that the provider token belongs to the authenticated Supabase user. Role checks are cached for at most one minute.

The table has row-level security enabled and no browser-facing policies. All database reads and writes go through the Node server using the service-role key. Keep actual IDs and keys only in the ignored local `.env`; `.env.example` contains blanks.

## Storage

Supabase Storage is not currently needed: the app has no user-uploaded images or documents. The Soulcity logo is a static local asset.

## API

- `GET /api/roster` — public roster and status totals
- `GET /api/me` — current Supabase sign-in, role, and storage status
- `POST /api/roster` — add a responder (authorized Discord role)
- `PATCH /api/roster/:id` — update a responder (authorized Discord role)
- `DELETE /api/roster/:id` — remove a responder (authorized Discord role)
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

Set `ROSTER_DATA_SOURCE=google_sheet` to make Google Sheets the only roster source. Supabase may remain configured for Discord sign-in and admin authorization, but it is not used for roster reads or writes.

Edits in the Sheet update the website directly. Website edits update the Sheet. Keep Discord IDs and internal notes restricted by sharing the Sheet only with authorized staff.

## Access control page

Discord user ID `1102116373703954513` is the super administrator. After signing in, open `/access.html` to grant other Discord users:

- Edit roster
- Delete roster entries
- Manage staff roles
- Sync Google Sheet
- View internal notes

The permissions are stored in the Supabase `access_permissions` table. Without Supabase database credentials, local deployments store them in `data/access.json`.

## Tests

```powershell
npm test
```
