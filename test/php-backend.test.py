#!/usr/bin/env python3
"""Integration tests against a disposable, empty MySQL database.

Set PHP_TEST_DB, PHP_TEST_HOST, PHP_TEST_PORT, PHP_TEST_USER and PHP_TEST_PASSWORD.
The test creates tables and data in that database; never use a production database.
"""
import http.cookiejar
import json
import os
from pathlib import Path
import socket
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request

root = Path(__file__).resolve().parent.parent
db = os.environ.get("PHP_TEST_DB", "")
if "test" not in db.lower():
    raise SystemExit("PHP_TEST_DB must name a disposable empty database containing 'test'.")
config = root / "test" / "php-backend.test.php"
key = "test-only-setup-key-0123456789-abcdefgh"
check = """$c=require $argv[1];
$dsn='mysql:host='.$c['db_host'].';port='.$c['db_port'].';dbname='.$c['db_name'];
$db=new PDO($dsn,$c['db_user'],$c['db_password'],[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
if ($db->query('SHOW TABLES')->fetch()) {fwrite(STDERR,"Test database must be empty.\\n"); exit(1);}"""
subprocess.run(["php", "-r", check, str(config)], cwd=root, check=True)
sock = socket.socket()
sock.bind(("127.0.0.1", 0))
port = sock.getsockname()[1]
sock.close()
env = dict(os.environ, PORTAL_CONFIG=str(config))
server = subprocess.Popen(["php", "-S", f"127.0.0.1:{port}", "-t", "public"],
                          cwd=root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
csrf = ""

def request(method, route, data=None, expected=200, token=True, multipart=None):
    global csrf
    url = f"http://127.0.0.1:{port}/api.php?route=" + urllib.parse.quote(route, safe="")
    headers = {}
    if method != "GET" and token:
        headers["X-CSRF-Token"] = csrf
    if multipart is not None:
        data, content_type = multipart
        headers["Content-Type"] = content_type
        if method == "PUT":
            method = "POST"
            url += "&_method=PUT"
    elif data is not None:
        data = json.dumps(data).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        response = opener.open(req, timeout=15)
    except urllib.error.HTTPError as err:
        response = err
    body = response.read()
    assert response.status == expected, (method, route, response.status, body)
    if response.headers.get_content_type() == "application/json":
        result = json.loads(body)
        csrf = result.get("csrfToken", csrf)
        return result
    return body

try:
    for _ in range(50):
        try:
            status = request("GET", "/api/auth/status")
            break
        except urllib.error.URLError:
            time.sleep(.1)
    else:
        raise AssertionError("PHP server did not start")
    assert status["setupRequired"] and not status["authenticated"]
    request("POST", "/api/auth/setup", {"username":"admin","password":"testing-password","setupKey":key}, 403, token=False)
    request("POST", "/api/auth/setup", {"username":"admin","password":"testing-password","setupKey":"wrong"}, 403)
    request("POST", "/api/auth/setup", {"username":"admin","password":"testing-password","setupKey":key}, 201)
    request("POST", "/api/auth/setup", {"username":"other","password":"testing-password","setupKey":key}, 409)
    migrations = request("GET", "/api/admin/migrations")
    assert migrations["pending"] == 0 and len(migrations["migrations"]) >= 3
    assert "CREATE TABLE" in request("GET", "/api/admin/migrations/001")["sql"]
    assert request("POST", "/api/admin/migrations/run")["applied"] == []
    group = request("POST", "/api/admin/groups", {"name":"Private","locked":True,"lockType":"pin","secret":"1234"}, 201)["id"]
    created = request("POST", "/api/admin/apps", {"groupId":group,"name":"Demo","url":"https://example.com/"}, 201)["app"]
    app_id = created["id"]
    request("PUT", f"/api/admin/apps/{app_id}", {"url":"http://127.0.0.1:13306/"})
    assert not request("POST", f"/api/admin/apps/{app_id}/favicon")["found"]
    request("PUT", f"/api/admin/apps/{app_id}", {"url":"https://example.com/"})
    assert request("PUT", "/api/admin/settings", {"theme":"dark","unlockMinutes":30})["settings"]["theme"] == "dark"
    request("PUT", "/api/admin/settings", {"theme":"invalid"}, 400)
    boundary = "portal-test-boundary"
    png = b"\x89PNG\r\n\x1a\n" + b"test-image"
    payload = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"name\"\r\n\r\nEdited\r\n"
               f"--{boundary}\r\nContent-Disposition: form-data; name=\"icon\"; filename=\"icon.png\"\r\n"
               "Content-Type: image/png\r\n\r\n").encode() + png + f"\r\n--{boundary}--\r\n".encode()
    edited = request("PUT", f"/api/admin/apps/{app_id}", multipart=(payload, f"multipart/form-data; boundary={boundary}"))["app"]
    assert edited["name"] == "Edited" and edited["icon"]["src"].startswith("api.php?route=")
    assert request("GET", f"/icons/app/{app_id}") == png
    request("POST", "/api/auth/logout")
    request("GET", "/api/auth/status")
    request("GET", f"/icons/app/{app_id}", expected=404)
    portal = request("GET", "/api/portal")
    assert portal["groups"][0]["apps"] is None
    for _ in range(4):
        request("POST", f"/api/portal/groups/{group}/unlock", {"secret":"9999"}, 401)
    request("POST", f"/api/portal/groups/{group}/unlock", {"secret":"9999"}, 429)
    request("POST", f"/api/portal/groups/{group}/unlock", {"secret":"1234"}, 429)
    request("GET", "/api/admin/groups", expected=401)
    request("POST", "/api/auth/login", {"username":"admin","password":"testing-password"})
    request("PUT", f"/api/admin/groups/{group}", {"name":"Private","locked":True,"lockType":"pin","secret":"1234"})
    request("POST", "/api/auth/logout")
    request("GET", "/api/auth/status")
    unlocked = request("POST", f"/api/portal/groups/{group}/unlock", {"secret":"1234"})
    assert unlocked["apps"][0]["name"] == "Edited"
    assert request("GET", f"/icons/app/{app_id}") == png
    request("POST", f"/api/portal/groups/{group}/lock")
    request("GET", f"/icons/app/{app_id}", expected=404)
    request("POST", "/api/auth/login", {"username":"admin","password":"testing-password"})
    long_password = "a" * 100
    request("POST", "/api/admin/account/password", {"currentPassword":"testing-password","newPassword":long_password})
    request("POST", "/api/auth/logout")
    request("GET", "/api/auth/status")
    request("POST", "/api/auth/login", {"username":"admin","password":"testing-password"}, 401)
    request("POST", "/api/auth/login", {"username":"admin","password":"a" * 72 + "b" * 28}, 401)
    request("POST", "/api/auth/login", {"username":"admin","password":long_password})
    bcrypt = """$p='legacy-test'; $h=password_hash($p,PASSWORD_BCRYPT);
foreach (['2a','2b','2y'] as $v) if (!password_verify($p, '$'.$v.substr($h,3))) exit(1);"""
    subprocess.run(["php", "-r", bcrypt], check=True)
    print("PHP backend integration tests passed")
finally:
    server.terminate()
    server.wait(timeout=10)
