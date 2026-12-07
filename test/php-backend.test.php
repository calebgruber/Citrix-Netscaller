<?php
// Persistent test fixture; no credentials are stored in this file.
return [
    'db_host' => getenv('PHP_TEST_HOST') ?: '127.0.0.1',
    'db_port' => (int)(getenv('PHP_TEST_PORT') ?: '3306'),
    'db_name' => getenv('PHP_TEST_DB'),
    'db_user' => getenv('PHP_TEST_USER'),
    'db_password' => getenv('PHP_TEST_PASSWORD'),
    'auto_migrate' => true,
    'setup_key' => 'test-only-setup-key-0123456789-abcdefgh',
    'cookie_secure' => false,
];
