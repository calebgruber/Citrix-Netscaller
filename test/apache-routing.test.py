#!/usr/bin/env python3
"""Exercise the shipped .htaccess with Apache and PHP CGI, without a database."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
MODULES = Path("/usr/lib/apache2/modules")
MODULE_NAMES = ("mpm_prefork", "authz_core", "authz_host", "access_compat",
                "rewrite", "dir", "mime", "alias", "actions", "cgi")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class ApacheRoutingTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        apache = shutil.which("apache2")
        php = Path("/usr/lib/cgi-bin/php")
        if not apache or not php.exists() or any(
                not (MODULES / f"mod_{name}.so").exists() for name in MODULE_NAMES):
            raise unittest.SkipTest("Apache, required Debian modules, or PHP CGI unavailable")

        cls.work = ROOT / "test" / f".apache-routing-{os.getpid()}"
        cls.work.mkdir()
        cls.process = None
        try:
            docroot = cls.work / "www"
            shutil.copytree(ROOT / "public", docroot)
            shutil.copytree(ROOT / "public", docroot / "nested")
            for site in (docroot, docroot / "nested"):
                # The real API loads this fixture and reports how the request arrived.
                (site / "config.php").write_text(
                    "<?php header('Content-Type: application/json'); "
                    "echo json_encode(['method'=>$_SERVER['REQUEST_METHOD'],"
                    "'route'=>$_GET['route']??'', 'body'=>file_get_contents('php://input')]); exit;")
                for name in ("config.php.bak", "config.php~", ".config.php.swp",
                             "config.bak.php", "config.tmp", "config-path.php.old", "CONFIG.PHP.TMP"):
                    (site / name).write_text("private fixture")

            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                cls.port = sock.getsockname()[1]
            config = cls.work / "httpd.conf"
            loads = "\n".join(f'LoadModule {name}_module "{MODULES}/mod_{name}.so"'
                              for name in MODULE_NAMES)
            config.write_text(f"""
ServerRoot "{cls.work}"
Listen 127.0.0.1:{cls.port}
ServerName localhost
PidFile "{cls.work}/httpd.pid"
ErrorLog "{cls.work}/error.log"
{loads}
TypesConfig /etc/mime.types
DocumentRoot "{docroot}"
<Directory "{docroot}">
    Options FollowSymLinks
    AllowOverride All
    Require all granted
</Directory>
ScriptAlias /test-php-cgi/ /usr/lib/cgi-bin/
<Directory /usr/lib/cgi-bin>
    Options ExecCGI FollowSymLinks
    Require all granted
</Directory>
AddHandler portal-php .php
Action portal-php /test-php-cgi/php
""")
            cls.log = (cls.work / "output.log").open("w")
            cls.process = subprocess.Popen([apache, "-X", "-f", str(config)],
                                           stdout=cls.log, stderr=cls.log)
            cls.opener = urllib.request.build_opener(NoRedirect)
            for _ in range(100):
                if cls.process.poll() is not None:
                    raise RuntimeError(f"Apache exited: {(cls.work / 'output.log').read_text()}")
                try:
                    cls.request("GET", "/")
                    break
                except urllib.error.URLError:
                    time.sleep(.05)
            else:
                raise RuntimeError("Apache did not start")
        except Exception:
            cls.tearDownClass()
            raise

    @classmethod
    def tearDownClass(cls):
        if cls.process is not None:
            cls.process.terminate()
            cls.process.wait(timeout=10)
        if hasattr(cls, "log"):
            cls.log.close()
        shutil.rmtree(cls.work, ignore_errors=True)

    @classmethod
    def request(cls, method, path, data=None):
        req = urllib.request.Request(f"http://127.0.0.1:{cls.port}{path}",
                                     data=data, method=method)
        try:
            return cls.opener.open(req, timeout=5)
        except urllib.error.HTTPError as error:
            return error

    def test_routes_and_redirects(self):
        for prefix in ("", "/nested"):
            for path, marker in (("/", b'id="admin-link"'),
                                 ("/admin", b'id="view-portal"'),
                                 ("/login", b'id="login-form"')):
                for _ in range(2):  # direct navigation and refresh
                    with self.subTest(prefix=prefix, path=path):
                        response = self.request("GET", prefix + path)
                        self.assertEqual(response.status, 200)
                        self.assertIn(marker, response.read())
            for old, new in (("index.html", ""), ("admin.html", "admin"), ("login.html", "login")):
                with self.subTest(prefix=prefix, old=old):
                    response = self.request("GET", f"{prefix}/{old}?x=one%20two&n=2")
                    self.assertEqual(response.status, 301)
                    location = urllib.parse.urlsplit(response.headers["Location"])
                    self.assertEqual(location.path, f"{prefix}/{new}")
                    self.assertEqual(location.query, "x=one%20two&n=2")
            for path in ("/assets/css/app.css", "/assets/js/common.js", "/assets/img/favicon.svg"):
                with self.subTest(prefix=prefix, path=path):
                    self.assertEqual(self.request("GET", prefix + path).status, 200)
            response = self.request("POST", prefix + "/api.php?route=%2Fapi%2Fauth%2Flogin",
                                    b'{"test":true}')
            self.assertEqual(response.status, 200)
            self.assertEqual(json.load(response),
                             {"method": "POST", "route": "/api/auth/login", "body": '{"test":true}'})

    def test_config_files_are_forbidden(self):
        for prefix in ("", "/nested"):
            for name in ("config.php", "config.php.bak", "config.php~", ".config.php.swp",
                         "config.bak.php", "config.tmp", "config-path.php.old", "CONFIG.PHP.TMP"):
                with self.subTest(prefix=prefix, name=name):
                    self.assertEqual(self.request("GET", f"{prefix}/{name}").status, 403)
                    self.assertEqual(self.request("POST", f"{prefix}/{name}", b"").status, 403)
            locator = self.work / "www" / prefix.lstrip("/") / "config-path.php"
            locator.write_text("<?php return '/private/config.php';")
            try:
                self.assertEqual(self.request("GET", f"{prefix}/config-path.php").status, 403)
            finally:
                locator.unlink()


if __name__ == "__main__":
    unittest.main()
