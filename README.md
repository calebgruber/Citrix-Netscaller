# Apps Portal

A self-hosted start page for bookmarks and internal apps, with group tabs, searchable app tiles, and optional PIN- or passcode-locked groups. This version is designed for ordinary PHP/MySQL hosting such as cPanel.

## Requirements

- PHP 8.1 or later, with PDO and the PDO MySQL driver enabled
- PHP sessions enabled by the hosting account
- A MySQL database and database user created in cPanel
- Apache with `.htaccess` overrides and `mod_rewrite` enabled for clean page URLs
- HTTPS for normal use

No Node.js, shell access, or command-line installation is required. The included `.htaccess` provides clean page URLs, and the app can be served from `public_html` or a subdirectory.
Your host must allow its rewrite, authorization, directory-index, and `Options -MultiViews` directives. If `/admin` or `/login` does not work, ask your host to enable the required Apache overrides and `mod_rewrite`.

## Install on cPanel

1. In cPanel, create a MySQL database and a database user, then assign that user to the database with **all privileges**. cPanel commonly adds your account prefix to both names; use the full prefixed names in the app configuration. Keep the database password private.
2. Confirm that the domain or subdomain uses PHP 8.1+ and that **PDO** and **pdo_mysql** are enabled. PHP sessions must also be available. cPanel's MultiPHP Manager and Select PHP Version tools, when provided by your host, are common places to check these settings.
3. Upload the **contents** of this repository's `public/` directory into `public_html/` (or a directory beneath it), including the hidden `.htaccess` file. In cPanel File Manager, enable **Show Hidden Files (dotfiles)** to see it. Do not upload the repository's test files.
4. In that same directory, copy `config.example.php` to `config.php`. First check that `.htaccess` is enforced as described below, then edit `config.php` with the cPanel database host, port, database name, username, and password. An optional `db_socket` can be used instead of the host and port.
5. Set `setup_key` in the private config to a random value of at least 32 characters, generated with a password manager. Before the first app request, set `auto_migrate` to `true` so the PHP backend can apply all pending bundled SQL migrations. Alternatively, import all three files in `public/migrations/` through phpMyAdmin in numeric order.
6. Visit the site's HTTPS URL. When there are no users, enter the configured setup key in the first-account form along with the administrator username and password. Setup is available only while the users table is empty. After the account is created, remove or blank `setup_key` in the config and set `auto_migrate` back to `false`.
7. Sign in, open **Admin**, and configure groups and apps. Set your browser's homepage or startup page to the portal yourself through that browser's settings; the portal does not configure browser startup.

The included `.htaccess` blocks direct web access to the configuration file. To verify that Apache is enforcing it, **before adding credentials**, create a temporary text file named `config.bak` containing only harmless test text in the same directory. Visit `https://your-site/config.bak` (include the portal subdirectory if applicable) and confirm the server returns **403 Forbidden**, then delete the temporary file. If it does not, do not store credentials there: ask your host to enable `.htaccess` or use a configuration file outside the web root. A check of `config.php` alone is not sufficient because PHP itself may deny the request even when `.htaccess` is ignored. Never leave configuration backups or copies containing credentials in a web-accessible directory.

Existing installations can keep using `PORTAL_CONFIG`, `config-path.php`, or `portal-config.php` outside the web root; these take precedence over or fall back from the local configuration. The database account needs enough privileges to create and update the app's schema during migrations and to read/write app data. Do not share the configuration contents or setup key.

If setup reports that the server configuration is missing, check that `config.php` is in the same directory as `api.php`. For an internal server error, verify the full cPanel-prefixed database and user names, password, database host, user privileges, PHP version, and PDO MySQL extension. Check the hosting account's PHP error log or ask your host for help; do not share your credentials or setup key.

## Database migrations and backups

Bundled migrations are in `public/migrations/` and are applied in numeric order when `auto_migrate` is enabled. Keep the migration files with the deployed PHP files. If you imported the SQL files manually, enabling `auto_migrate` afterward is safe: the migration SQL is idempotent, and the backend will record its migration checksums. For an existing installation, take a complete database backup before importing data or applying a migration; use cPanel's phpMyAdmin to export/import SQL when shell access is unavailable.

To move an existing Apps Portal database, export its tables and data from the old MySQL database, select the newly created cPanel database in phpMyAdmin, and import the SQL backup there. Update the private PHP config to point to that cPanel database, then temporarily enable `auto_migrate` and visit the site so any pending PHP migrations are applied. Existing users (including bcrypt password hashes), groups, apps, settings, and stored icons are retained when their tables are included in the backup. Do not import a backup over a database containing data you need to keep.

Existing Node server-side session records are not PHP sessions and are not reused. Users must sign in again after the move; no session conversion is supported. Keep the backup until you have checked that the portal and its data work on the new host. After migration, turn `auto_migrate` off again. For future schema updates, back up first, deploy the matching migration files, enable migrations for the update, visit the site, then disable migrations again.

The previous Node version could accept secrets longer than 72 bytes, including multibyte UTF-8 strings; legacy bcrypt hashes effectively compare only the first 72 bytes. Change affected passwords and group passcodes after migration. The PHP login and unlock endpoints reject inputs longer than 128 bytes, so an affected legacy secret may need to be changed on the old installation before migration. New PHP passwords and passcodes accept up to 128 **bytes**, not characters. Secrets over 72 bytes are SHA-384 prehashed and stored with a tagged bcrypt hash so all bytes matter; these hashes are not compatible with the legacy Node server. Rolling back to Node requires resetting credentials that use this format.

## Security and behavior

- **Locked groups** require the group's PIN or passcode to reveal its app list. This protects the group view in the portal; it does not secure the destination applications or replace their own authentication and authorization.
- **Requires internal network** is a visual lock marker on an app tile. It does not detect whether the visitor is on an internal network and does not block access to the app.
- App icons can use a provided icon URL or uploaded image. In Admin, **Re-fetch favicon** asks the server to try the target site's `/favicon.ico`; saving an app does not trigger a server-side fetch. This best-effort fetch requires PHP cURL, uses public IPv4 addresses, does not follow redirects or inspect page HTML for other icon declarations, and has 5-second and 512 KiB limits. The browser also tries `/favicon.ico` directly. If neither source works, the portal shows a fallback letter tile. Uploaded icons and explicit icon URLs take precedence over a fetched favicon. Uploaded SVGs are served with a sandboxing content security policy.
- HTTPS is strongly recommended, especially because login and group unlock credentials are submitted to the portal. Keep secure cookies enabled on production HTTPS sites. A locked group is not a substitute for HTTPS.
- The setup key is an installation safeguard, not a replacement for protecting the private config file and database credentials. Remove it once the first account exists.
- As with any self-hosted web app, security also depends on the hosting account, PHP configuration, database access controls, and keeping deployed files current. Do not assume a marker or hidden portal content makes an app itself private.

## Browser startup

The portal cannot change browser settings. Once installed, open the portal in your browser and manually set its HTTPS address as the home page or startup page using that browser's own settings. The browser's startup behavior and policies are controlled by the user or device administrator.

## Optional integration tests

The PHP integration tests require Python 3, PHP 8.1+ with PDO MySQL, and a disposable, **empty** MySQL database whose name contains `test`. Never use a production database. The test creates tables and data and does not remove them; use a fresh empty database for each run. Configure `PHP_TEST_DB`, `PHP_TEST_USER`, and `PHP_TEST_PASSWORD` in the environment. `PHP_TEST_HOST` and `PHP_TEST_PORT` default to `127.0.0.1` and `3306`. Then run from the repository root:

```bash
python3 test/php-backend.test.py
```

These are development tests; they are not needed to install the portal on cPanel.
For clean URL checks, `python3 test/apache-routing.test.py` exercises `.htaccess` with Apache and PHP CGI on a compatible Debian-style installation; `node test/frontend-routing.test.js` checks frontend redirects. These tools are not required on the hosting server.
