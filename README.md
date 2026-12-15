# Soulcity EMS RP roster

A small, self-hosted Soulcity EMS staff roster with search, filters, responder profiles, Discord OAuth sign-in, and an admin-only roster editor. The starter data is fictional and lives in `data/roster.json`.

The interface uses Soulcity's public wordmark and #LifeInSoulcity identity with a matching blue, cyan, and green theme.

## Run locally

Requires Node.js 20 or newer. From this folder:

```powershell
npm start
```

Open `http://localhost:3000`. The roster works without Discord OAuth; editing is disabled until OAuth is configured.

## Enable Discord admin access

1. Create a Discord application and OAuth2 client secret in the Discord Developer Portal.
2. Add the exact redirect URI `http://localhost:3000/auth/discord/callback` to the application's OAuth2 redirect URLs for local development.
3. Copy `.env.example` to `.env` and set `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_GUILD_ID`, `DISCORD_ADMIN_ROLE_ID`, and a long random `SESSION_SECRET`. The callback URI defaults to `PUBLIC_BASE_URL/auth/discord/callback`.
4. Enable Developer Mode in Discord and copy the ID of the community server and the role that should manage the roster into `DISCORD_GUILD_ID` and `DISCORD_ADMIN_ROLE_ID`.
5. Start the server. For production, set `PUBLIC_BASE_URL` to the HTTPS deployment URL, register the resulting callback URI with Discord, and keep `.env` private.

Keep actual IDs and secrets only in the local `.env` file. `.env.example` contains blank placeholders, and `.env` is excluded by `.gitignore`.

Anyone can sign in with Discord, but roster management is available only to members who hold the configured role in the configured server. When role authorization is configured, sign-in requests the `identify` and `guilds.members.read` scopes. Role membership is rechecked against Discord at least once per minute; roster mutations also require a same-origin request.

## API

- `GET /api/roster` — public roster and status totals
- `GET /api/me` — current sign-in and admin status
- `POST /api/roster` — add a responder (admin)
- `PATCH /api/roster/:id` — update a responder (admin)
- `DELETE /api/roster/:id` — remove a responder (admin)
- `POST /auth/logout` — clear the sign-in cookie

The roster is stored as JSON at `data/roster.json` by default. Override it with `ROSTER_FILE`.

## Tests

```powershell
npm test
```
