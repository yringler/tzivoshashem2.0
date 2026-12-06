# Authentication

Base URL: `https://tzivoshashem.com` (behind Cloudflare). Classic PHP session.

## 1. Login

```
POST /mobile/reg/ajax/auth.php
Content-Type: application/x-www-form-urlencoded; charset=UTF-8
X-Requested-With: XMLHttpRequest
Origin: https://tzivoshashem.com
Referer: https://tzivoshashem.com/mobile/reg/

username=<username>&password=<password>
```

- No CSRF token, nonce, or captcha observed.
- No app cookies are required beforehand (only Google Analytics cookies were present).
- Login page form fields are `#login` / `#pwd`; the page's jQuery maps them to `username` / `password`.

**Response**
- Headers: `Set-Cookie: PHPSESSID=<32 hex>; path=/` (no HttpOnly/Secure/expiry → session cookie).
- Body: `text/html`, **plain text** (not JSON) — a key string. On failure the page shows
  "oops! The username or password you entered is incorrect" — failure body format **UNVERIFIED**
  (probably empty / `0` / `false`; treat anything that isn't a base64-looking string as failure).

## 2. The `admin` key

After login the page's JS stores a cookie `admin=<key>` (via js.cookie.js, `path=/`).

The key is **base64 of `<familyId>:<64 hex chars>`**, e.g. decoded: `100001:<64 hex>`.
- The 64-hex part is probably a SHA-256 (of what is unknown).
- **UNVERIFIED** that the auth.php body equals the admin cookie value exactly — confirm by comparing
  (or `atob(body)` and check it starts with `<familyId>:`). The observed cookie and the
  Print-link `admin=` param share the same prefix (`MTAw…`).
- The same key appears URL-encoded in the Print Missions link:
  `/mission_report/newParentPrint.php?id=<child>&admin=<urlencoded key>`

## 3. Authenticated requests

Send both cookies on every call:

```
Cookie: PHPSESSID=<sid>; admin=<key>
```

Some endpoints also take the key in the body (`getChildren.php`: `admin=<key>`).
Keep `X-Requested-With: XMLHttpRequest` on AJAX endpoints to mirror the real client.

## 4. Session check

`POST /mobile/reg/ajax/checkAuth.php` is called on page loads. Body/response **UNVERIFIED**.
Practical approach: treat any non-JSON / login-page / redirect response on a data call as
"session expired" and re-login once.

## 5. Logout

The family page has a "logout" link; endpoint not captured. Sessions are PHP sessions and will
expire server-side. Note: if the `admin` key is derived from account data rather than the session,
it may stay valid after logout (see SECURITY_NOTES.md).
