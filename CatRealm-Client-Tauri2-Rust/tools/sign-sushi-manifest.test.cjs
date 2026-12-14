'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { rawPublicKey, signManifest } = require('./sign-sushi-manifest.cjs');

test('signs exact manifest bytes with the embedded publisher key', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const publicBase64 = rawPublicKey(publicKey).toString('base64');
  const body = Buffer.from('version: 2.0.0\r\npath: CatRealm-Sushi_2.0.0_x64-setup.exe\r\nsha512: abcd\r\n');
  const signed = signManifest(body, pem, publicBase64);
  const signature = Buffer.from(signed.subarray(body.length).toString('utf8').match(/^signature: (.+)\n$/)[1], 'base64');
  assert.ok(crypto.verify(null, body, publicKey, signature));
  assert.equal(crypto.verify(null, Buffer.from(body.toString().replace('2.0.0', '2.0.1')), publicKey, signature), false);
  assert.throws(() => signManifest(body, pem, rawPublicKey(crypto.generateKeyPairSync('ed25519').publicKey).toString('base64')), /does not match/);
  assert.throws(() => signManifest(signed, pem, publicBase64), /no signature line/);
});

test('CLI fails closed without a key and signs a release manifest when configured', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sushi-sign-'));
  try {
    const manifest = path.join(dir, 'latest-sushi.yml');
    const body = Buffer.from('version: 2.0.0\npath: CatRealm-Sushi_2.0.0_x64-setup.exe\n');
    fs.writeFileSync(manifest, body);
    const script = path.join(__dirname, 'sign-sushi-manifest.cjs');
    const missing = spawnSync(process.execPath, [script, manifest], { encoding: 'utf8', env: { ...process.env, SUSHI_UPDATE_SIGNING_KEY_PEM: '', CATREALM_SUSHI_UPDATE_PUBLIC_KEY: '' } });
    assert.notEqual(missing.status, 0);
    assert.deepEqual(fs.readFileSync(manifest), body);

    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    const env = { ...process.env,
      SUSHI_UPDATE_SIGNING_KEY_PEM: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      CATREALM_SUSHI_UPDATE_PUBLIC_KEY: rawPublicKey(publicKey).toString('base64') };
    const signed = spawnSync(process.execPath, [script, manifest], { encoding: 'utf8', env });
    assert.equal(signed.status, 0, signed.stderr);
    const output = fs.readFileSync(manifest);
    const signature = Buffer.from(output.subarray(body.length).toString().match(/^signature: (.+)\n$/)[1], 'base64');
    assert.ok(crypto.verify(null, body, publicKey, signature));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
