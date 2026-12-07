# Apps Portal

A self-hosted start page for your bookmarks and internal apps, styled after the NetScaler (Citrix Gateway) AAA
unified portal: a dark header with group **tabs**, a grid of app tiles, and a clean log-on page. Set it as your
browser home page and every app is one click away.

## Features

- **Groups as tabs**: put apps into groups. Each group is a tab, and you can drag to reorder groups and apps.
- **Locked groups**: protect a group with a numeric **PIN** or a **passcode**. Its apps are never sent to the
  browser until it is unlocked. Unlocks expire after a configurable time, wrong attempts are rate limited, and the
  group is temporarily locked after 5 failures.
- **Internal network badge**: mark an app as *requires internal network* and its tile shows a small 🔒 lock symbol.
- **Icons**: the site's favicon is fetched automatically. An uploaded icon or icon URL always overrides it. If
  neither is available, a coloured letter tile is shown.
- **Opens in a new tab**: every app opens in a new tab (`target="_blank"`, `rel="noopener noreferrer"`).
- **Fast**: the portal renders instantly from a local cache, then refreshes in the background. Type to search,
  `/` focuses search, Enter opens the first match, and ← / → switch tabs.
- **Customisable**: portal title, accent colour, and light/dark/system theme. You can also require a login to view
  the portal at all.
- **MySQL** storage with versioned **database migrations** that you can view and run from **Admin → Database**.
- **Secure by default**: bcrypt password hashing, CSRF tokens, session fixation protection, login/unlock rate
  limiting, a strict Content-Security-Policy, http/https-only links, and uploaded icons validated by content and
  served sandboxed.

## Requirements

- Node.js 22.9+
- MySQL 8.0+ (or a compatible MariaDB)

## Setup

1. Create a database and user:

   ```sql
   CREATE DATABASE apps_portal CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   CREATE USER 'portal'@'localhost' IDENTIFIED BY 'change-me';
   GRANT ALL PRIVILEGES ON apps_portal.* TO 'portal'@'localhost';
   ```

2. Configure and start:

   ```bash
   cp .env.example .env   # then edit DB_* settings
   npm install
   npm start
   ```

3. Open <http://localhost:8080/login> and create your admin account (this only works while no account exists).
   Then go to **Admin** (the ⚙ icon) to add groups and apps.

4. Set `http://<your-server>:8080/` as your browser's home page / startup page.

### Database migrations

Schema changes live in `migrations/NNN_name.sql` and are recorded in the `schema_migrations` table.

- By default, pending migrations are applied on startup (`AUTO_MIGRATE=true`).
- **Admin → Database** shows every migration and its status, lets you view its SQL, and has a button to run pending
  migrations.
- From the command line: `npm run migrate`, or `npm run migrate -- --status` to only show status.

To add a migration, create the next numbered file (for example `migrations/003_add_something.sql`). Applied
migrations should not be edited; the admin page flags checksum mismatches.

### Connecting to MySQL

MySQL 8's default `caching_sha2_password` authentication needs a secure channel. Use one of:

- `DB_SOCKET=/var/run/mysqld/mysqld.sock` when MySQL runs on the same machine
- `DB_SSL=true` (optionally `DB_SSL_CA=/path/ca.pem`) for a remote server
- `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true`, only on trusted networks

### HTTPS / reverse proxy

When serving through a reverse proxy with HTTPS (recommended if the portal is reachable by anyone else), set
`TRUST_PROXY=1` and `COOKIE_SECURE=true`.

## Configuration

See [`.env.example`](.env.example) for every option. `SESSION_SECRET` is optional; if it is not set, a random
secret is generated once and stored in the database.

## Development

```bash
npm test
```

The integration tests need MySQL. They use the `DB_*` settings and **drop and recreate** the database named by
`TEST_DB_NAME` (default `apps_portal_test`). If MySQL is unreachable, they are skipped.
