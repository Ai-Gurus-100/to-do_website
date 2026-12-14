# Listo: a simple to-do list web app

Listo is a to-do list app with user accounts. You sign up, create lists, add items, and tick them off. Everything is stored on the server, so your lists show up on any device you log in from.

- **Live app:** `https://<your-app>.onrender.com` _(fill in after deploying)_
- **Test account:** `demo@example.com` / `demo-password-123` _(change it for the live site, see [Test account](#test-account))_

## What was built

**Required features**

- **Accounts:** sign up with email and password, log in, and log out. The session lasts across page refreshes for 30 days, or until you log out.
- **Clear errors** for empty fields, an invalid email, a short password, wrong credentials, and duplicate accounts.
- **Signed-out visitors** are sent to the login page. Every list API call returns `401` without a valid session.
- **Lists:** create, rename, and delete. Deleting asks for confirmation first. Each list shows how many items are still open.
- **Items:** add, edit text, mark done or not done, and delete. Done items are struck through and move to the bottom of the list.
- **Data isolation:** every database query is scoped to the logged-in user. Another user's list or item ID returns `404`, exactly like an ID that doesn't exist.
- **Works on phones and desktops.** On a phone you see your lists first, then open one.

**Stretch goals included**

- Due dates on items. Overdue items are highlighted in red, and items due today in amber.
- Filter a list by All, Open or Done, plus a "Clear completed" button.
- Dark mode. It follows your system setting, and a toggle in the header overrides it.
- Accessibility: everything works from the keyboard, form fields have labels, errors are announced to screen readers, and there is a skip link and visible focus.
- Automated tests that run on every push, using GitHub Actions ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

## Stack and hosting

| Part     | Choice                                                                                        |
| -------- | --------------------------------------------------------------------------------------------- |
| Backend  | Node.js 22, Express 5                                                                         |
| Database | PostgreSQL (`pg` driver). The schema is in [db/schema.sql](db/schema.sql) and is applied automatically when the app starts |
| Auth     | Built in: bcrypt password hashes plus server-side sessions in an HttpOnly cookie              |
| Frontend | Plain HTML, CSS and JavaScript, with no build step ([public/](public/))                       |
| Tests    | `node:test` and `supertest` against a real Postgres database                                  |
| Hosting  | [Render](https://render.com) web service and Render Postgres ([render.yaml](render.yaml))     |

### Security

- **Passwords** are hashed with bcrypt (cost 12) and never stored or logged in plain text.
- **Sessions:** each session token is a random 256-bit value. The cookie is `HttpOnly` and `SameSite=Lax`, and `Secure` in production. Only a SHA-256 hash of the token is stored in the database.
- **Ownership checks:** every list and item query includes `user_id = <current user>`, so changing an ID in a URL or API request can't reach another user's data. The tests cover this.
- **Login and sign-up** are rate-limited. A login with an unknown email takes the same time as a wrong password, so attackers can't tell which emails have accounts.
- **Cross-site requests:** API calls that change data are rejected when they come from another origin.
- **Secure headers:** Helmet sets a Content Security Policy (no inline scripts) and HSTS.
- **HTTPS:** in production, plain HTTP requests are redirected to HTTPS.
- **SQL injection:** every query is parameterised.
- **Secrets** live only in environment variables. `.env` is git-ignored, and [.env.example](.env.example) shows the variables.

## Running it locally

You need **Node.js 20 or newer** and **Docker** (for Postgres). If you already have Postgres installed, you can skip Docker: point `DATABASE_URL` at your own database instead.

```bash
git clone <this-repo-url> listo
cd listo
npm install
cp .env.example .env          # Windows PowerShell: Copy-Item .env.example .env
docker compose up -d          # starts Postgres on port 5433 (with older Docker: docker-compose up -d)
npm run seed                  # optional: creates demo@example.com / demo-password-123
npm run dev                   # http://localhost:3000
```

The Docker database uses port **5433**, so it won't clash with a Postgres that's already installed on 5432.

### Running the tests

```bash
npm test
```

The tests use `TEST_DATABASE_URL` (the `listo_test` database, which Docker creates for you). **All tables in that database are dropped on every run**, so never point it at real data. The tests cover sign-up, login, logout, validation errors, list and item CRUD, open counts, and the isolation checks that stop one user from reading or changing another user's data.

### Environment variables

| Variable            | Required | Purpose                                                        |
| ------------------- | -------- | -------------------------------------------------------------- |
| `DATABASE_URL`      | yes      | Postgres connection string                                     |
| `TEST_DATABASE_URL` | tests    | Throwaway database for `npm test`                              |
| `PORT`              | no       | Port to listen on (default 3000)                               |
| `NODE_ENV`          | prod     | Set to `production` to turn on secure cookies and the HTTPS redirect |
| `DATABASE_SSL`      | no       | `true` to force SSL when the URL has no `sslmode`              |
| `SEED_EMAIL`, `SEED_PASSWORD` | no | Login details for the demo account that `npm run seed` creates |

## Deploying to Render

1. Push this repository to GitHub.
2. In Render, go to **New → Blueprint** and select the repo. [render.yaml](render.yaml) creates the web service and a Postgres database and connects them. `NODE_ENV=production` is set for you.
3. Wait for the first deploy to finish. The app runs its database migrations on startup.
4. Seed the test account. Open the web service's **Shell** tab and run:
   ```bash
   SEED_EMAIL=judge@example.com SEED_PASSWORD='<a strong password>' npm run seed
   ```
5. Open the `https://….onrender.com` URL. Render provides the HTTPS certificate.

Any host that runs Node and offers Postgres (Railway, Fly.io, or a VM) also works. Set `DATABASE_URL` and `NODE_ENV=production`, then run `npm start`.

## Test account

The seed script creates an account with three lists (Groceries, Hackathon prep, Weekend), a mix of done and open items, and some due dates, one of which is overdue. Running it again resets the account. For the live site, seed it with your own email and password (step 4 above) and share those with the judges.

## Project layout

```
src/
  server.js         entry point: connects, migrates, listens
  app.js            Express app: security middleware, routes, static files
  auth.js           session create/destroy, loadUser and requireAuth middleware
  db.js             Postgres pool and migration runner
  routes/auth.js    sign up, log in, log out, current user
  routes/lists.js   lists and items API (all queries scoped to the user)
db/schema.sql       tables and indexes
public/             the frontend (index.html, app.js, styles.css)
scripts/seed.js     demo account
test/api.test.js    API tests
```

### API

All endpoints return JSON. Every endpoint except `/api/auth/*` needs a session.

```
POST   /api/auth/signup            { email, password }
POST   /api/auth/login             { email, password }
POST   /api/auth/logout
GET    /api/auth/me
GET    /api/lists                  lists with open_count and total_count
POST   /api/lists                  { name }
GET    /api/lists/:id              { list, items }
PATCH  /api/lists/:id              { name }
DELETE /api/lists/:id
POST   /api/lists/:id/items        { text, due_date? }
DELETE /api/lists/:id/items/completed
PATCH  /api/items/:id              { text?, done?, due_date? }
DELETE /api/items/:id
```

## Known issues and limitations

- **Render free plan:** the free web service sleeps after 15 minutes without traffic, so the first request after that can take 30–60 seconds. Free Postgres databases expire after 30 days. Use a paid instance type for the judging period, or point `DATABASE_URL` at another Postgres provider such as Neon.
- **No password reset** and no Google or GitHub sign-in yet. Lists can't be shared with other users.
- **No drag-and-drop reordering:** items are shown in the order they were added, with open items first.
- **Dark mode preference** is saved only in the current browser (it isn't a per-account setting).
