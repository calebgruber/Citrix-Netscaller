<?php
declare(strict_types=1);

function respond($body, int $status = 200): never {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($body, JSON_INVALID_UTF8_SUBSTITUTE | JSON_UNESCAPED_SLASHES);
    exit;
}
function fail(int $status, string $message): never { respond(['error' => $message], $status); }
function query(PDO $db, string $sql, array $params = []): PDOStatement {
    $stmt = $db->prepare($sql);
    $stmt->execute($params);
    return $stmt;
}
function one(PDO $db, string $sql, array $params = []): ?array {
    $row = query($db, $sql, $params)->fetch();
    return $row === false ? null : $row;
}
function migrationFiles(): array {
    $result = [];
    foreach (glob(__DIR__ . '/migrations/*.sql') ?: [] as $path) {
        $file = basename($path);
        if (!preg_match('/^(\d+)_([A-Za-z0-9_-]+)\.sql$/D', $file, $m)) continue;
        if (isset($result[$m[1]])) throw new RuntimeException('Duplicate migration version.');
        $sql = file_get_contents($path);
        if ($sql === false) throw new RuntimeException('Cannot read migration.');
        $result[$m[1]] = ['version' => $m[1], 'name' => str_replace('_', ' ', $m[2]), 'file' => $file, 'sql' => $sql, 'checksum' => hash('sha256', $sql)];
    }
    uksort($result, fn($a, $b) => (int)$a <=> (int)$b);
    return $result;
}
function ensureMigrationTable(PDO $db): void {
    $db->exec("CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(32) NOT NULL PRIMARY KEY, name VARCHAR(255) NOT NULL, checksum CHAR(64) NOT NULL, execution_ms INT UNSIGNED NOT NULL DEFAULT 0, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}
function migrationStatus(PDO $db): array {
    ensureMigrationTable($db);
    $rows = query($db, 'SELECT * FROM schema_migrations')->fetchAll();
    $recorded = [];
    foreach ($rows as $row) $recorded[$row['version']] = $row;
    $list = [];
    foreach (migrationFiles() as $m) {
        $r = $recorded[$m['version']] ?? null;
        $list[] = ['version'=>$m['version'], 'name'=>$m['name'], 'file'=>$m['file'], 'status'=>$r ? 'applied' : 'pending', 'appliedAt'=>$r['applied_at'] ?? null, 'executionMs'=>isset($r['execution_ms']) ? (int)$r['execution_ms'] : null, 'checksumMismatch'=>$r ? !hash_equals($r['checksum'], $m['checksum']) : false];
        unset($recorded[$m['version']]);
    }
    foreach ($recorded as $r) $list[] = ['version'=>$r['version'], 'name'=>$r['name'], 'file'=>null, 'status'=>'missing', 'appliedAt'=>$r['applied_at'], 'executionMs'=>(int)$r['execution_ms'], 'checksumMismatch'=>false];
    usort($list, fn($a, $b) => (int)$a['version'] <=> (int)$b['version']);
    return $list;
}
function migrate(PDO $db): array {
    if ((int)(one($db, "SELECT GET_LOCK('apps_portal_migrations', 30) AS acquired")['acquired'] ?? 0) !== 1) throw new RuntimeException('Could not acquire migration lock.');
    $applied = [];
    try {
        $status = migrationStatus($db);
        foreach ($status as $s) if ($s['checksumMismatch']) throw new RuntimeException('Migration checksum mismatch.');
        $files = migrationFiles();
        foreach ($status as $s) {
            if ($s['status'] !== 'pending') continue;
            $m = $files[$s['version']];
            $start = microtime(true);
            $db->exec($m['sql']);
            query($db, 'INSERT INTO schema_migrations (version,name,checksum,execution_ms) VALUES (?,?,?,?)', [$m['version'], $m['name'], $m['checksum'], (int)((microtime(true)-$start)*1000)]);
            $applied[] = $m['version'];
        }
    } finally { query($db, "SELECT RELEASE_LOCK('apps_portal_migrations')"); }
    return $applied;
}
function settings(PDO $db): array {
    $raw = ['portal_title'=>'Apps Portal','accent_color'=>'#0a7bc2','theme'=>'light','require_login'=>'0','unlock_minutes'=>'15'];
    foreach (query($db, 'SELECT setting_key, setting_value FROM settings') as $row) if (array_key_exists($row['setting_key'], $raw)) $raw[$row['setting_key']] = $row['setting_value'];
    return ['portalTitle'=>$raw['portal_title'], 'accentColor'=>$raw['accent_color'], 'theme'=>$raw['theme'], 'requireLogin'=>$raw['require_login']==='1', 'unlockMinutes'=>(int)$raw['unlock_minutes'] ?: 15];
}
function updateSettings(PDO $db, array $input): array {
    $map = ['portalTitle'=>'portal_title','accentColor'=>'accent_color','theme'=>'theme','requireLogin'=>'require_login','unlockMinutes'=>'unlock_minutes'];
    $updates = []; $errors = [];
    foreach ($map as $api => $key) {
        if (!array_key_exists($api, $input)) continue;
        $v = $input[$api]; $valid = false;
        if ($api === 'portalTitle' && is_string($v)) { $v = trim($v); $valid = strlen($v) >= 1 && strlen($v) <= 60; }
        if ($api === 'accentColor' && is_string($v) && preg_match('/^#[a-f0-9]{6}$/iD', $v)) { $v = strtolower($v); $valid = true; }
        if ($api === 'theme') $valid = is_string($v) && in_array($v, ['light','dark','auto'], true);
        if ($api === 'requireLogin' && in_array($v, [true,false,0,1,'0','1'], true)) { $v = ($v === true || $v === 1 || $v === '1') ? '1' : '0'; $valid = true; }
        if ($api === 'unlockMinutes' && (is_int($v) || (is_string($v) && ctype_digit($v))) && (int)$v >= 1 && (int)$v <= 1440) { $v = (string)(int)$v; $valid = true; }
        if ($valid) $updates[$key] = $v; else $errors[] = "Invalid value for $api.";
    }
    if (!$errors) foreach ($updates as $key=>$v) query($db, 'INSERT INTO settings (setting_key,setting_value) VALUES (?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)', [$key,$v]);
    return $errors;
}
function id($value): ?int {
    if ((!is_string($value) && !is_int($value)) || !preg_match('/^[1-9][0-9]{0,9}$/D', (string)$value)) return null;
    $n = (int)$value; return $n <= 4294967295 ? $n : null;
}
function text($v, int $max): string {
    if (!is_scalar($v)) return '';
    $v = trim((string)$v);
    return function_exists('mb_substr') ? mb_substr($v, 0, $max, 'UTF-8') : substr($v, 0, $max);
}
function truthy($v): bool { return in_array($v, [true,1,'1','true','on'], true); }
function url($v): ?string {
    if (!is_string($v) || strlen($v) > 2048 || preg_match('/[\x00-\x20\x7f]/', $v)) return null;
    $parts = parse_url($v);
    if (!$parts || !isset($parts['scheme'], $parts['host']) || !in_array(strtolower($parts['scheme']), ['http','https'], true) || !filter_var($v, FILTER_VALIDATE_URL)) return null;
    return $v;
}
function imageMime(string $data): ?string {
    if (str_starts_with($data, "\x89PNG\r\n\x1a\n")) return 'image/png';
    if (str_starts_with($data, "\xff\xd8\xff")) return 'image/jpeg';
    if (str_starts_with($data, 'GIF87a') || str_starts_with($data, 'GIF89a')) return 'image/gif';
    if (substr($data, 0, 4) === 'RIFF' && substr($data, 8, 4) === 'WEBP') return 'image/webp';
    if (str_starts_with($data, "\x00\x00\x01\x00") || str_starts_with($data, "\x00\x00\x02\x00")) return 'image/x-icon';
    $head = strtolower(ltrim(substr($data, 0, 1024), "\xef\xbb\xbf \t\r\n"));
    if ((str_starts_with($head, '<svg') || str_starts_with($head, '<?xml') || str_starts_with($head, '<!--')) && str_contains($head, '<svg')) return 'image/svg+xml';
    return null;
}
function isUnlocked(array $g): bool {
    if (!$g['is_locked']) return true;
    $entry = $_SESSION['unlocked'][$g['id']] ?? null;
    return is_array($entry) && ($entry['exp'] ?? 0) > time() && hash_equals($entry['fp'] ?? '', hash('sha256', (string)$g['pin_hash']));
}
const APP_COLUMNS = 'id, group_id, name, url, description, requires_internal, sort_order, icon_url, updated_at, icon_data IS NOT NULL AS has_icon, favicon_data IS NOT NULL AS has_favicon';
function app(array $r): array {
    $icon = ['type'=>'none', 'src'=>null];
    if ($r['has_icon'] || (!$r['icon_url'] && $r['has_favicon'])) {
        $icon = ['type'=>$r['has_icon'] ? 'custom' : 'favicon', 'src'=>'api.php?route='.rawurlencode('/icons/app/'.$r['id']).'&v='.rawurlencode((string)strtotime($r['updated_at']))];
    } elseif ($r['icon_url']) $icon = ['type'=>'url','src'=>$r['icon_url']];
    return ['id'=>(int)$r['id'],'groupId'=>(int)$r['group_id'],'name'=>$r['name'],'url'=>$r['url'],'description'=>$r['description'],'requiresInternal'=>(bool)$r['requires_internal'],'icon'=>$icon];
}
function appsFor(PDO $db, int $group): array {
    return array_map('app', query($db, 'SELECT '.APP_COLUMNS.' FROM apps WHERE group_id=? ORDER BY sort_order,name,id', [$group])->fetchAll());
}
function getApp(PDO $db, int $id): ?array {
    $r = one($db, 'SELECT '.APP_COLUMNS.' FROM apps WHERE id=?', [$id]); return $r ? app($r) : null;
}
function rateLimit(PDO $db, string $kind, int $limit, int $seconds): void {
    if (random_int(1, 100) === 1) query($db, 'DELETE FROM php_rate_limits WHERE expires_at < NOW() LIMIT 1000');
    $key = hash('sha256', $kind.':'.($_SERVER['REMOTE_ADDR'] ?? 'unknown'));
    query($db, 'INSERT INTO php_rate_limits (rate_key,attempts,expires_at) VALUES (?,1,DATE_ADD(NOW(), INTERVAL ? SECOND)) ON DUPLICATE KEY UPDATE attempts=IF(expires_at<=NOW(),1,attempts+1), expires_at=IF(expires_at<=NOW(),DATE_ADD(NOW(), INTERVAL ? SECOND),expires_at)', [$key,$seconds,$seconds]);
    $row = one($db, 'SELECT attempts, GREATEST(1,TIMESTAMPDIFF(SECOND,NOW(),expires_at)) AS retry FROM php_rate_limits WHERE rate_key=?', [$key]);
    if ((int)$row['attempts'] > $limit) { header('Retry-After: '.$row['retry']); fail(429, 'Too many attempts. Please wait a few minutes and try again.'); }
}
function passwordError($p): ?string {
    if (!is_string($p) || strlen($p) < 8) return 'Password must be at least 8 characters.';
    if (strlen($p) > 128 || str_contains($p, "\0")) return 'Password must be at most 128 characters and contain no NUL bytes.';
    return null;
}
function makeHash(string $p): string {
    // Preserve all bytes of long secrets without bcrypt's 72-byte truncation.
    if (strlen($p) > 72) return '$portal-sha384$'.password_hash(base64_encode(hash('sha384', $p, true)), PASSWORD_BCRYPT, ['cost'=>12]);
    return password_hash($p, PASSWORD_BCRYPT, ['cost'=>12]);
}
function verifySecret(string $secret, string $hash): bool {
    $prefix = '$portal-sha384$';
    if (str_starts_with($hash, $prefix)) return password_verify(base64_encode(hash('sha384', $secret, true)), substr($hash, strlen($prefix)));
    return password_verify($secret, $hash);
}
function signedIn(PDO $db): bool {
    if (empty($_SESSION['userId']) || empty($_SESSION['authHash'])) return false;
    $u = one($db, 'SELECT username,password_hash FROM users WHERE id=?', [$_SESSION['userId']]);
    if (!$u || !hash_equals($_SESSION['authHash'], hash('sha256', $u['password_hash']))) { unset($_SESSION['userId'], $_SESSION['username'], $_SESSION['authHash']); return false; }
    $_SESSION['username'] = $u['username']; return true;
}
function signIn(array $u): void {
    session_regenerate_id(true);
    $_SESSION = ['userId'=>(int)$u['id'], 'username'=>$u['username'], 'authHash'=>hash('sha256', $u['password_hash']), 'csrfToken'=>bin2hex(random_bytes(32))];
}
function refreshFavicon(PDO $db, int $id, string $page): bool {
    if (!function_exists('curl_init')) return false;
    $parts = parse_url($page);
    if (!$parts || !isset($parts['scheme'], $parts['host']) || !in_array(strtolower($parts['scheme']), ['http','https'], true)) return false;
    $host = $parts['host'];
    $port = $parts['port'] ?? (strtolower($parts['scheme']) === 'https' ? 443 : 80);
    // Connect only to a validated public address, with DNS pinned and redirects disabled.
    $addresses = filter_var($host, FILTER_VALIDATE_IP) ? [$host] : (gethostbynamel($host) ?: []);
    if (!$addresses) return false;
    foreach ($addresses as $address) {
        if (!filter_var($address, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4 | FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) return false;
        $n = (int)sprintf('%u', ip2long($address));
        foreach ([
            ['0.0.0.0',8], ['100.64.0.0',10], ['192.0.0.0',24], ['192.0.2.0',24],
            ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24], ['224.0.0.0',4],
            ['240.0.0.0',4]
        ] as [$network, $bits]) {
            $mask = (0xffffffff << (32 - $bits)) & 0xffffffff;
            if (($n & $mask) === ((int)sprintf('%u', ip2long($network)) & $mask)) return false;
        }
    }
    $authority = str_contains($host, ':') ? "[$host]" : $host;
    $target = strtolower($parts['scheme']).'://'.$authority.':'.$port.'/favicon.ico';
    $data = ''; $tooLarge = false;
    $ch = curl_init($target);
    $resolveAddress = str_contains($addresses[0], ':') ? '['.$addresses[0].']' : $addresses[0];
    curl_setopt_array($ch, [
        CURLOPT_FOLLOWLOCATION=>false, CURLOPT_CONNECTTIMEOUT=>3, CURLOPT_TIMEOUT=>5,
        CURLOPT_PROXY=>'',
        CURLOPT_PROTOCOLS=>CURLPROTO_HTTP | CURLPROTO_HTTPS,
        CURLOPT_RESOLVE=>[$host.':'.$port.':'.$resolveAddress],
        CURLOPT_HTTPHEADER=>['Accept: image/*'], CURLOPT_USERAGENT=>'AppsPortal/1.0',
        CURLOPT_WRITEFUNCTION=>function ($ch, $chunk) use (&$data, &$tooLarge) {
            if (strlen($data) + strlen($chunk) > 512 * 1024) { $tooLarge = true; return 0; }
            $data .= $chunk; return strlen($chunk);
        },
    ]);
    $ok = curl_exec($ch); $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE); curl_close($ch);
    $mime = $ok !== false && !$tooLarge && $status >= 200 && $status < 300 ? imageMime($data) : null;
    query($db, 'UPDATE apps SET favicon_data=?, favicon_mime=?, favicon_fetched_at=NOW() WHERE id=? AND url=?', [$mime ? $data : null,$mime,$id,$page]);
    return $mime !== null;
}
function groupPayload(array $body, ?array $old): array {
    $name = text($body['name'] ?? ($old['name'] ?? ''), 100);
    if (!$name) fail(400, 'Group name is required.');
    $locked = array_key_exists('locked', $body) ? truthy($body['locked']) : (bool)($old['is_locked'] ?? false);
    $type = $body['lockType'] ?? ($old['lock_type'] ?? 'pin');
    if (!in_array($type, ['pin','passcode'], true)) fail(400, 'Lock type must be "pin" or "passcode".');
    $hash = $old['pin_hash'] ?? null;
    if (!$locked) $hash = null;
    else {
        $secret = $body['secret'] ?? '';
        if (!is_string($secret)) fail(400, 'Invalid PIN or passcode.');
        if ($secret !== '') {
            if ($type === 'pin' && !preg_match('/^[0-9]{4,12}$/D', $secret)) fail(400, 'PIN must be 4-12 digits.');
            if ($type === 'passcode' && (strlen($secret) < 4 || strlen($secret) > 128 || str_contains($secret, "\0"))) fail(400, 'Passcode must be 4-128 bytes.');
            $hash = makeHash($secret);
        } elseif (!$hash || ($old && $old['lock_type'] !== $type)) fail(400, $type === 'pin' ? 'A PIN is required for a locked group.' : 'A passcode is required for a locked group.');
    }
    return [$name,(int)$locked,$type,$hash];
}
function appPayload(PDO $db, array $body, ?array $old): array {
    $name = text($body['name'] ?? ($old['name'] ?? ''), 100);
    if (!$name) fail(400, 'App name is required.');
    $url = url($body['url'] ?? ($old['url'] ?? null));
    if (!$url) fail(400, 'URL must be a valid http:// or https:// address.');
    $group = id($body['groupId'] ?? ($old['group_id'] ?? null));
    if (!$group) fail(400, 'A group is required.');
    if (!one($db, 'SELECT id FROM app_groups WHERE id=?', [$group])) fail(400, 'Group not found.');
    $description = text($body['description'] ?? ($old['description'] ?? ''), 255);
    $internal = array_key_exists('requiresInternal', $body) ? truthy($body['requiresInternal']) : (bool)($old['requires_internal'] ?? false);
    $iconUrl = $old['icon_url'] ?? null;
    if (array_key_exists('iconUrl', $body)) {
        if ($body['iconUrl'] === '') $iconUrl = null;
        elseif (!($iconUrl = url($body['iconUrl']))) fail(400, 'Icon URL must be a valid http:// or https:// address.');
    }
    $data = $old['icon_data'] ?? null; $mime = $old['icon_mime'] ?? null;
    if (truthy($body['removeIcon'] ?? false)) { $data = null; $mime = null; }
    if (isset($_FILES['icon']) && $_FILES['icon']['error'] !== UPLOAD_ERR_NO_FILE) {
        $f = $_FILES['icon'];
        if ($f['error'] !== UPLOAD_ERR_OK || $f['size'] > 1048576 || !is_uploaded_file($f['tmp_name'])) fail(400, 'Icon must be 1 MB or smaller.');
        $data = file_get_contents($f['tmp_name']);
        if ($data === false || !($mime = imageMime($data))) fail(400, 'Icon must be a PNG, JPEG, GIF, WebP, ICO or SVG image.');
    }
    return [$group,$name,$url,$description,(int)$internal,$iconUrl,$data,$mime];
}
