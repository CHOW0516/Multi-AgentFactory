// Native Node runner tests the emitted Electron module against actual loopback HTTP sockets.
const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { connectGoogleMail, cancelGoogleMail } = require('../../dist-electron/google-mail.cjs');
let backend;
afterEach(async () => {
  cancelGoogleMail();
  if (backend) {
    backend.closeAllConnections();
    await new Promise((resolve) => backend.close(resolve));
    backend = undefined;
  }
});
async function api() {
  const state = randomBytes(32).toString('base64url');
  const code = randomBytes(24).toString('base64url');
  const appSession = randomBytes(32).toString('base64url');
  let redirect = '', completed = 0;
  backend = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk.toString();
    const body = JSON.parse(text);
    response.setHeader('Content-Type', 'application/json');
    if (request.headers.authorization !== `Bearer ${appSession}`) { response.writeHead(401).end('{}'); return; }
    if (request.url.endsWith('connect/start')) {
      redirect = body.redirect_uri;
      assert.equal(new URL(redirect).hostname, '127.0.0.1');
      response.end(JSON.stringify({ authorization_url: `https://accounts.google.com/o/oauth2/v2/auth?state=${state}` }));
    } else {
      if (body.code !== code || body.state !== state) { response.writeHead(400).end('{}'); return; }
      completed += 1; response.end(JSON.stringify({ status: 'connected' }));
    }
  });
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${backend.address().port}`, appSession,
    callback: () => `${redirect}?state=${state}&code=${code}`, invalid: () => `${redirect}?state=wrong&code=${code}`,
    completed: () => completed };
}
test('ephemeral desktop callback posts code/state directly to the configured API', async () => {
  const server = await api();
  let browser;
  const result = await connectGoogleMail(server.base, server.appSession, (url) => {
    browser = (async () => {
      assert.equal(new URL(url).origin, 'https://accounts.google.com');
      assert.notEqual(new URL(server.callback()).port, new URL(server.base).port);
      assert.equal((await fetch(server.invalid())).status, 400);
      assert.equal((await fetch(server.callback())).status, 200);
    })();
    return browser;
  });
  await browser;
  assert.equal(result, undefined); // No Google code/credential is returned to the renderer.
  assert.equal(server.completed(), 1);
});
test('cancelling closes the listener without completing an exchange', async () => {
  const server = await api();
  let opened;
  const ready = new Promise((resolve) => { opened = resolve; });
  const pending = connectGoogleMail(server.base, server.appSession, async () => { opened(); });
  const rejected = assert.rejects(pending, /cancelled/);
  await ready;
  cancelGoogleMail();
  await rejected;
  assert.equal(server.completed(), 0);
});
test('invalid API protocol opens no browser', async () => {
  let opened = false;
  await assert.rejects(connectGoogleMail('file:///tmp/backend', 'unused-app-session', async () => { opened = true; }), /Invalid API/);
  assert.equal(opened, false);
});
