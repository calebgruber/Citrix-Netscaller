<?php
// Copy outside the document root as portal-config.php, or set PORTAL_CONFIG to its path.
return [
    'db_host' => '127.0.0.1',
    'db_port' => 3306,
    'db_name' => 'apps_portal',
    'db_user' => 'portal',
    'db_password' => '',
    // Optional Unix socket takes precedence over host/port.
    'db_socket' => '',
    // Set true only during installation to apply the bundled migrations.
    'auto_migrate' => false,
    // Generate with: php -r 'echo bin2hex(random_bytes(32)), PHP_EOL;'
    // Remove this key after creating the first admin.
    'setup_key' => '',
    // Use HTTPS in production; set false only for local HTTP development.
    'cookie_secure' => true,
];
