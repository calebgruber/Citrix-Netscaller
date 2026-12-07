<?php
// Copy to config-path.php and set an absolute path OUTSIDE the web document root.
// For a site one directory below public_html, this example uses its parent.
return dirname(__DIR__, 2) . '/portal-config.php';
