// node --test tests/compatible.test.cjs
const { test, after } = require('node:test');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const https = require('node:https');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { buildSync } = require('esbuild');

const dir = mkdtempSync(join(tmpdir(), 'mesh-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const outfile = join(dir, 'provider.cjs');
buildSync({
  entryPoints: ['providers/CompatibleProvider.ts'],
  bundle: true, outfile, platform: 'node', format: 'cjs',
});
const { CompatibleProvider } = require(outfile);

function setup(t, status = 200, content = 'answer') {
  const calls = [];
  function request(url, options, respond) {
    const req = new EventEmitter();
    req.end = data => {
      calls.push({ url: String(url), options, body: JSON.parse(data) });
      const res = new EventEmitter();
      res.statusCode = status;
      res.setEncoding = () => {};
      res.resume = () => {};
      respond(res);
      res.emit('data', JSON.stringify({ choices: [{ message: { content } }] }));
      res.emit('end');
      req.emit('close');
    };
    return req;
  }
  t.mock.method(https, 'request', request);
  const settings = { compatibleBaseUrl: 'https://example.org/team/v1/', providerModels: { compatible: ['team/model'] } };
  return { provider: new CompatibleProvider(() => settings), settings, calls };
}

test('manual model, one POST including prefix, no discovery or stored key', async t => {
  const { provider, calls, settings } = setup(t);
  provider.setKey('sample');
  assert.deepEqual(await provider.getAvailableModels(), ['team/model']);
  assert.equal(calls.length, 0);
  const text = '  ご相談 👋\n'.repeat(200);
  const updates = [];
  assert.equal(await provider.generateResponse(text, x => updates.push(x)), 'answer');
  assert.deepEqual(updates, ['answer']);
  assert.equal(calls.length, 1);
  const { url, body, options } = calls[0];
  assert.equal(url, 'https://example.org/team/v1/chat/completions');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers.Authorization, 'Bearer sample');
  assert.equal(body.model, 'team/model');
  assert.equal(body.messages[1].content, text);
  assert.equal(JSON.stringify(settings).includes('sample'), false);
});

test('no transport for missing configuration, invalid URLs or a different base', async t => {
  const { provider, settings, calls } = setup(t);
  await assert.rejects(provider.generateResponse('note'));
  provider.setKey('sample');
  settings.compatibleBaseUrl = 'https://other.example/v1';
  await assert.rejects(provider.generateResponse('note'));
  for (const url of ['http://example.org', 'https://user@localhost', 'https://example.org/?a=b',
    'https://example.org/#a', 'https://example.org/v1/chat/completions', 'invalid']) {
    settings.compatibleBaseUrl = url;
    provider.setKey('new');
    await assert.rejects(provider.generateResponse('note'));
  }
  settings.compatibleBaseUrl = 'https://example.org/v1';
  provider.setKey('sample');
  settings.providerModels.compatible = [];
  await assert.rejects(provider.generateResponse('note'));
  assert.equal(calls.length, 0);
});

test('no retry, redirect or response body in errors', async t => {
  for (const status of [307, 401, 429, 503, 200]) {
    const { provider, calls } = setup(t, status, null);
    provider.setKey('sample');
    await assert.rejects(provider.generateResponse('note'), status === 200 ? /content/ : new RegExp('HTTP ' + status + '$'));
    assert.equal(calls.length, 1);
  }
});
