export const V_BROWSER_PRIVACY_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>V Browser Privacy Policy</title>
  <style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:48px auto;padding:0 20px;color:#171717}h1,h2{line-height:1.25}small{color:#666}</style>
</head>
<body>
  <h1>V Browser Privacy Policy</h1>
  <p><small>Effective August 4, 2026</small></p>
  <p>V Browser lets a user authorize V to assist in selected Chrome tabs or their ordinary Chrome profile. It processes browser data only to perform the task requested by the user.</p>
  <h2>Data handled</h2>
  <p>The service may process device identity and label, extension/browser version, authorization scope, ordinary tab metadata, authorized page content and interactive structure, requested browser actions, minimal action results, and grant/lease/connection metadata.</p>
  <p>V Browser excludes Chrome internal pages, extension pages, and incognito windows. It does not intentionally collect passwords, authentication cookies, 2FA secrets, or payment credentials, and these values are not written to Broker audit logs.</p>
  <h2>Use and sharing</h2>
  <p>Data is used only for the requested browser-assistance task. It is not sold, used for advertising, or shared for unrelated purposes. Cloudflare carries the encrypted connection; the AI provider configured for V may process the minimum task context needed to perform the request.</p>
  <h2>Retention</h2>
  <p>The Broker does not retain raw DOM, screenshots, form values, messages, cookies, or passwords. Device registration and hashed credentials remain until revoked. Grants expire automatically. Minimal audit metadata is capped at the latest 1,000 Broker events, with older events removed as new events arrive.</p>
  <h2>User controls</h2>
  <p>Users can authorize the whole ordinary browser profile or selected tabs, disconnect immediately, and revoke devices or grants. Disconnecting detaches active debugger sessions and removes the local pairing credential.</p>
  <h2>Security</h2>
  <p>Browser connections are outbound and encrypted. Enrollment tokens are single-use. Server-side device credentials are stored only as hashes. Control is protected by exclusive, expiring Session-bound leases and fencing tokens.</p>
  <h2>Contact</h2>
  <p>For privacy or deletion requests, contact Versa through <a href="https://makaron.app">makaron.app</a>.</p>
</body>
</html>`;
