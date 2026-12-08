<?php
declare(strict_types=1);
require_once __DIR__.'/backend.php';

ini_set('display_errors', '0');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
try {
    define('PORTAL_API_ENTRY', true);
    $locator = __DIR__.'/config-path.php';
    $envConfig = getenv('PORTAL_CONFIG');
    $usingLocalConfig = false;
    if ($envConfig !== false && $envConfig !== '') {
        $configPath = $envConfig;
    } elseif (is_file($locator)) {
        $configPath = require $locator;
    } elseif (file_exists(__DIR__.'/config.php') || is_link(__DIR__.'/config.php')) {
        $localConfig = __DIR__.'/config.php';
        $localConfigReal = realpath($localConfig);
        $localDirectoryReal = realpath(__DIR__);
        if (is_link($localConfig) || !is_file($localConfig) || !$localConfigReal ||
            !$localDirectoryReal || $localConfigReal !== $localDirectoryReal.DIRECTORY_SEPARATOR.'config.php') {
            fail(503, 'Same-directory server configuration is invalid.');
        }
        $configPath = $localConfig;
        $usingLocalConfig = true;
    } else {
        $configPath = dirname(__DIR__).'/portal-config.php';
    }
    if (!is_string($configPath) || !is_file($configPath)) fail(503, 'Server configuration is missing.');
    $configReal = realpath($configPath);
    $documentRoot = realpath($_SERVER['DOCUMENT_ROOT'] ?? __DIR__);
    $insideDocumentRoot = $configReal && $documentRoot &&
        ($configReal === $documentRoot || str_starts_with($configReal, $documentRoot.DIRECTORY_SEPARATOR));
    $canonicalLocalConfig = realpath(__DIR__).DIRECTORY_SEPARATOR.'config.php';
    $allowedLocalConfig = $usingLocalConfig && !is_link(__DIR__.'/config.php') && $configReal === $canonicalLocalConfig;
    if (!$configReal || !$documentRoot || ($insideDocumentRoot && !$allowedLocalConfig)) fail(503, 'Server configuration must be outside the document root, except for the canonical config.php.');
    $config = require $configPath;
    if (!is_array($config)) fail(503, 'Server configuration is invalid.');
    $socket = $config['db_socket'] ?? '';
    $dsn = 'mysql:'.($socket ? 'unix_socket='.$socket : 'host='.($config['db_host'] ?? '127.0.0.1').';port='.(int)($config['db_port'] ?? 3306)).';dbname='.($config['db_name'] ?? '').';charset=utf8mb4';
    $db = new PDO($dsn, $config['db_user'] ?? '', $config['db_password'] ?? '', [PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC, PDO::ATTR_EMULATE_PREPARES=>false, PDO::MYSQL_ATTR_MULTI_STATEMENTS=>true]);
    if (!empty($config['auto_migrate'])) migrate($db);
    ini_set('session.use_strict_mode', '1');
    ini_set('session.use_only_cookies', '1');
    session_name('portal_php');
    session_set_cookie_params(['lifetime'=>0,'path'=>rtrim(str_replace('\\','/',dirname($_SERVER['SCRIPT_NAME'] ?? '/')), '/').'/', 'secure'=>(bool)($config['cookie_secure'] ?? true), 'httponly'=>true, 'samesite'=>'Lax']);
    session_start();
    $_SESSION['csrfToken'] ??= bin2hex(random_bytes(32));
    $route = $_GET['route'] ?? '';
    if (!is_string($route) || !str_starts_with($route, '/') || strlen($route) > 512) fail(404, 'Not found.');
    $method = $_SERVER['REQUEST_METHOD'];
    if ($method === 'POST' && ($_GET['_method'] ?? '') === 'PUT') $method = 'PUT';
    if (!in_array($method, ['GET','HEAD','OPTIONS'], true)) {
        $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
        if (!is_string($token) || !hash_equals($_SESSION['csrfToken'], $token)) fail(403, 'Invalid or missing CSRF token. Reload the page and try again.');
    }
    $body = $_POST;
    if (str_starts_with(strtolower($_SERVER['CONTENT_TYPE'] ?? ''), 'application/json')) {
        if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 102400) fail(400, 'Invalid request body.');
        $raw = file_get_contents('php://input', false, null, 0, 102401);
        if ($raw === false || strlen($raw) > 102400) fail(400, 'Invalid request body.');
        $body = json_decode($raw, true);
        if (!is_array($body)) fail(400, 'Invalid request body.');
    }
    $authenticated = signedIn($db);
    if ($route === '/api/auth/status' && $method === 'GET') {
        $s = settings($db); $count = one($db, 'SELECT COUNT(*) AS n FROM users');
        respond(['portalTitle'=>$s['portalTitle'],'accentColor'=>$s['accentColor'],'setupRequired'=>(int)$count['n']===0,'authenticated'=>$authenticated,'username'=>$authenticated ? $_SESSION['username'] : null,'csrfToken'=>$_SESSION['csrfToken']]);
    }
    if ($route === '/api/auth/setup' && $method === 'POST') {
        rateLimit($db, 'login', 20, 900);
        $key = $config['setup_key'] ?? ''; $provided = $body['setupKey'] ?? '';
        if (!is_string($key) || strlen($key) < 32 || !is_string($provided) || !hash_equals($key, $provided)) fail(403, 'Setup is disabled or the setup key is invalid.');
        $username = $body['username'] ?? ''; $password = $body['password'] ?? null;
        if (!is_string($username) || !preg_match('/^[A-Za-z0-9._@-]{1,64}$/D', $username)) fail(400, 'Username must be 1-64 characters (letters, numbers, . _ @ -).');
        if ($error = passwordError($password)) fail(400, $error);
        $hash = makeHash($password);
        if ((int)(one($db, "SELECT GET_LOCK('apps_portal_setup', 10) AS acquired")['acquired'] ?? 0) !== 1) fail(503, 'Setup is temporarily unavailable.');
        try {
            if ((int)one($db, 'SELECT COUNT(*) AS n FROM users')['n'] !== 0) fail(409, 'Setup has already been completed.');
            query($db, 'INSERT INTO users (username,password_hash) VALUES (?,?)', [$username,$hash]);
            $uid = (int)$db->lastInsertId();
        } finally { query($db, "SELECT RELEASE_LOCK('apps_portal_setup')"); }
        signIn(['id'=>$uid,'username'=>$username,'password_hash'=>$hash]);
        respond(['ok'=>true,'username'=>$username,'csrfToken'=>$_SESSION['csrfToken']], 201);
    }
    if ($route === '/api/auth/login' && $method === 'POST') {
        rateLimit($db, 'login', 20, 900);
        $username = $body['username'] ?? null; $password = $body['password'] ?? null;
        if (!is_string($username) || !is_string($password) || strlen($password) > 128) fail(400, 'Username and password are required.');
        $u = one($db, 'SELECT id,username,password_hash FROM users WHERE username=?', [$username]);
        $valid = verifySecret($password, $u['password_hash'] ?? '$2y$12$4r1oT9tf2FUiUQ1Y4DAuuOG6J6TMgRJixR.oZ96k2gJSQUT4NrHcS');
        if (!$u || !$valid) fail(401, 'Incorrect user name or password.');
        signIn($u); respond(['ok'=>true,'username'=>$u['username'],'csrfToken'=>$_SESSION['csrfToken']]);
    }
    if ($route === '/api/auth/logout' && $method === 'POST') {
        $_SESSION = []; session_destroy();
        setcookie(session_name(), '', ['expires'=>time()-3600,'path'=>session_get_cookie_params()['path'],'secure'=>(bool)($config['cookie_secure'] ?? true),'httponly'=>true,'samesite'=>'Lax']);
        respond(['ok'=>true]);
    }
    if (str_starts_with($route, '/api/admin/') && !$authenticated) fail(401, 'Authentication required.');
    if (($route === '/api/portal' || preg_match('#^/api/portal/groups/[0-9]+/unlock$#D', $route) || str_starts_with($route, '/icons/')) && settings($db)['requireLogin'] && !$authenticated) respond(['error'=>'Login required.','loginRequired'=>true], 401);
    if ($route === '/api/portal' && $method === 'GET') {
        $s = settings($db); $groups = [];
        foreach (query($db, 'SELECT id,name,is_locked,lock_type,pin_hash FROM app_groups ORDER BY sort_order,id') as $g) {
            $unlocked = isUnlocked($g);
            $groups[] = ['id'=>(int)$g['id'],'name'=>$g['name'],'locked'=>(bool)$g['is_locked'],'lockType'=>$g['lock_type'],'unlocked'=>$unlocked,'apps'=>$unlocked ? appsFor($db, (int)$g['id']) : null];
        }
        respond(['settings'=>['portalTitle'=>$s['portalTitle'],'accentColor'=>$s['accentColor'],'theme'=>$s['theme']],'user'=>$authenticated ? ['username'=>$_SESSION['username']] : null,'groups'=>$groups]);
    }
    if (preg_match('#^/api/portal/groups/([0-9]+)/(unlock|lock)$#D', $route, $m) && $method === 'POST') {
        $gid = id($m[1]); if (!$gid) fail(404, 'Group not found.');
        if ($m[2] === 'lock') { unset($_SESSION['unlocked'][$gid]); respond(['ok'=>true]); }
        rateLimit($db, 'unlock', 30, 900);
        $secret = $body['secret'] ?? null;
        if (!is_string($secret) || $secret === '' || strlen($secret) > 128) fail(400, 'A PIN or passcode is required.');
        $db->beginTransaction();
        $g = one($db, 'SELECT *, GREATEST(0,TIMESTAMPDIFF(SECOND,NOW(),locked_until)) AS retry FROM app_groups WHERE id=? FOR UPDATE', [$gid]);
        if (!$g) { $db->rollBack(); fail(404, 'Group not found.'); }
        if (!$g['is_locked']) { $db->commit(); respond(['ok'=>true,'apps'=>appsFor($db,$gid)]); }
        if ((int)$g['retry'] > 0) { $db->commit(); header('Retry-After: '.$g['retry']); fail(429, 'Too many attempts. Try again in '.ceil((int)$g['retry']/60).' minute(s).'); }
        if (!$g['pin_hash'] || !verifySecret($secret, $g['pin_hash'])) {
            $attempts = (int)$g['failed_attempts'] + 1;
            if ($attempts >= 5) { query($db, 'UPDATE app_groups SET failed_attempts=0,locked_until=DATE_ADD(NOW(), INTERVAL 5 MINUTE) WHERE id=?', [$gid]); $db->commit(); header('Retry-After: 300'); fail(429, 'Too many attempts. Group locked for 5 minutes.'); }
            query($db, 'UPDATE app_groups SET failed_attempts=?,locked_until=NULL WHERE id=?', [$attempts,$gid]); $db->commit(); respond(['error'=>'Incorrect PIN or passcode.','attemptsLeft'=>5-$attempts], 401);
        }
        query($db, 'UPDATE app_groups SET failed_attempts=0,locked_until=NULL WHERE id=?', [$gid]); $db->commit();
        $_SESSION['unlocked'][$gid] = ['exp'=>time()+settings($db)['unlockMinutes']*60, 'fp'=>hash('sha256', $g['pin_hash'])];
        respond(['ok'=>true,'apps'=>appsFor($db,$gid)]);
    }
    if (preg_match('#^/icons/app/([0-9]+)$#D', $route, $m) && $method === 'GET') {
        $r = one($db, 'SELECT a.*,g.id AS gid,g.is_locked,g.pin_hash FROM apps a JOIN app_groups g ON g.id=a.group_id WHERE a.id=?', [id($m[1])]);
        if (!$r || (!$authenticated && !isUnlocked(['id'=>$r['gid'],'is_locked'=>$r['is_locked'],'pin_hash'=>$r['pin_hash']]))) { http_response_code(404); exit; }
        $data = $r['icon_data'] ?? $r['favicon_data']; $mime = $r['icon_data'] !== null ? $r['icon_mime'] : $r['favicon_mime'];
        if ($data === null || imageMime($data) !== $mime) { http_response_code(404); exit; }
        header('Content-Type: '.$mime); header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox");
        header('Cache-Control: private, no-store'); echo $data; exit;
    }
    if ($route === '/api/admin/groups' && $method === 'GET') {
        $groups = [];
        foreach (query($db, 'SELECT id,name,is_locked,lock_type,pin_hash IS NOT NULL AS has_pin FROM app_groups ORDER BY sort_order,id') as $g) {
            $groups[] = ['id'=>(int)$g['id'],'name'=>$g['name'],'locked'=>(bool)$g['is_locked'],'lockType'=>$g['lock_type'],'hasPin'=>(bool)$g['has_pin'],'apps'=>appsFor($db, (int)$g['id'])];
        }
        respond(['groups'=>$groups]);
    }
    if ($route === '/api/admin/groups' && $method === 'POST') {
        $p = groupPayload($body, null);
        $order = one($db, 'SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM app_groups')['n'];
        query($db, 'INSERT INTO app_groups (name,is_locked,lock_type,pin_hash,sort_order) VALUES (?,?,?,?,?)', [...$p,$order]);
        respond(['id'=>(int)$db->lastInsertId()], 201);
    }
    if ($route === '/api/admin/groups/reorder' && $method === 'POST') {
        $ids = $body['ids'] ?? null;
        if (!is_array($ids) || count($ids) > 1000 || count(array_filter($ids, fn($v)=>id($v) === null))) fail(400, 'ids must be an array of group ids.');
        $db->beginTransaction();
        foreach ($ids as $i=>$value) query($db, 'UPDATE app_groups SET sort_order=? WHERE id=?', [$i,id($value)]);
        $db->commit(); respond(['ok'=>true]);
    }
    if (preg_match('#^/api/admin/groups/([0-9]+)$#D', $route, $m)) {
        $gid = id($m[1]); $g = $gid ? one($db, 'SELECT * FROM app_groups WHERE id=?', [$gid]) : null;
        if (!$g) fail(404, 'Group not found.');
        if ($method === 'PUT') {
            $p = groupPayload($body, $g);
            query($db, 'UPDATE app_groups SET name=?,is_locked=?,lock_type=?,pin_hash=?,failed_attempts=0,locked_until=NULL WHERE id=?', [...$p,$gid]);
            respond(['ok'=>true]);
        }
        if ($method === 'DELETE') { query($db, 'DELETE FROM app_groups WHERE id=?', [$gid]); respond(['ok'=>true]); }
    }
    if ($route === '/api/admin/apps' && $method === 'POST') {
        $p = appPayload($db, $body, null);
        $order = one($db, 'SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM apps WHERE group_id=?', [$p[0]])['n'];
        query($db, 'INSERT INTO apps (group_id,name,url,description,requires_internal,icon_url,icon_data,icon_mime,sort_order) VALUES (?,?,?,?,?,?,?,?,?)', [...$p,$order]);
        $aid = (int)$db->lastInsertId();
        // Fetching is explicitly requested via the favicon endpoint to keep writes bounded.
        respond(['app'=>getApp($db,$aid)], 201);
    }
    if ($route === '/api/admin/apps/reorder' && $method === 'POST') {
        $gid = id($body['groupId'] ?? null); $ids = $body['ids'] ?? null;
        if (!$gid || !is_array($ids) || count($ids)>5000 || count(array_filter($ids, fn($v)=>id($v)===null))) fail(400, 'groupId and ids are required.');
        if (!one($db, 'SELECT id FROM app_groups WHERE id=?', [$gid])) fail(404, 'Group not found.');
        $db->beginTransaction();
        foreach ($ids as $i=>$value) query($db, 'UPDATE apps SET group_id=?,sort_order=? WHERE id=?', [$gid,$i,id($value)]);
        $db->commit(); respond(['ok'=>true]);
    }
    if (preg_match('#^/api/admin/apps/([0-9]+)(/favicon)?$#D', $route, $m)) {
        $aid = id($m[1]); $old = $aid ? one($db, 'SELECT * FROM apps WHERE id=?', [$aid]) : null;
        if (!$old) fail(404, 'App not found.');
        if (!empty($m[2]) && $method === 'POST') {
            $found = refreshFavicon($db, $aid, $old['url']);
            respond(['found'=>$found,'app'=>getApp($db,$aid)]);
        }
        if (empty($m[2]) && $method === 'PUT') {
            $p = appPayload($db, $body, $old);
            $order = $old['sort_order'];
            if ($p[0] !== (int)$old['group_id']) $order = one($db, 'SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM apps WHERE group_id=?', [$p[0]])['n'];
            $changed = $p[2] !== $old['url'];
            query($db, 'UPDATE apps SET group_id=?,name=?,url=?,description=?,requires_internal=?,icon_url=?,icon_data=?,icon_mime=?,sort_order=?'.($changed ? ',favicon_data=NULL,favicon_mime=NULL,favicon_fetched_at=NULL' : '').' WHERE id=?', [...$p,$order,$aid]);
            respond(['app'=>getApp($db,$aid)]);
        }
        if (empty($m[2]) && $method === 'DELETE') { query($db, 'DELETE FROM apps WHERE id=?', [$aid]); respond(['ok'=>true]); }
    }
    if ($route === '/api/admin/settings' && $method === 'GET') respond(['settings'=>settings($db)]);
    if ($route === '/api/admin/settings' && $method === 'PUT') {
        $errors = updateSettings($db, $body);
        if ($errors) fail(400, implode(' ', $errors));
        respond(['settings'=>settings($db)]);
    }
    if ($route === '/api/admin/account/password' && $method === 'POST') {
        $new = $body['newPassword'] ?? null;
        if ($error = passwordError($new)) fail(400, $error);
        $u = one($db, 'SELECT id,password_hash FROM users WHERE id=?', [$_SESSION['userId']]);
        if (!$u || !is_string($body['currentPassword'] ?? null) || !verifySecret($body['currentPassword'], $u['password_hash'])) fail(401, 'Current password is incorrect.');
        $hash = makeHash($new);
        query($db, 'UPDATE users SET password_hash=? WHERE id=?', [$hash,$u['id']]);
        query($db, "DELETE FROM sessions WHERE JSON_UNQUOTE(JSON_EXTRACT(data, '$.userId')) = ?", [(string)$u['id']]);
        $_SESSION['authHash'] = hash('sha256', $hash);
        respond(['ok'=>true]);
    }
    if ($route === '/api/admin/migrations' && $method === 'GET') {
        $list = migrationStatus($db);
        respond(['migrations'=>$list,'pending'=>count(array_filter($list, fn($m)=>$m['status']==='pending'))]);
    }
    if ($route === '/api/admin/migrations/run' && $method === 'POST') {
        $applied = migrate($db); $list = migrationStatus($db);
        respond(['applied'=>$applied,'migrations'=>$list,'pending'=>count(array_filter($list, fn($m)=>$m['status']==='pending'))]);
    }
    if (preg_match('#^/api/admin/migrations/([0-9]+)$#D', $route, $m) && $method === 'GET') {
        $migration = migrationFiles()[$m[1]] ?? null;
        if (!$migration) fail(404, 'Migration not found.');
        unset($migration['checksum']); respond($migration);
    }
    fail(404, 'Not found.');
} catch (Throwable $e) {
    if (isset($db) && $db->inTransaction()) $db->rollBack();
    error_log('Portal backend error: '.get_class($e));
    respond(['error'=>'Internal server error.'], 500);
}
