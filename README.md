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

## Tests

```powershell
npm test
```
