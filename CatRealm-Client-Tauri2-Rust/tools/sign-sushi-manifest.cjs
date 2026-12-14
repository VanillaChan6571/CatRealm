'use strict';

// Sign the exact manifest bytes with an Ed25519 release key. The signature is
// the last line, so the existing landing-page parser can keep reading version
// and path while the native updater verifies the whole signed body.
const crypto = require('node:crypto');
const fs = require('node:fs');
const { TextDecoder } = require('node:util');

function rawPublicKey(publicKey) {
  const key = publicKey.type === 'public' ? publicKey : crypto.createPublicKey(publicKey);
  const der = key.export({ type: 'spki', format: 'der' });
  const prefix = Buffer.from('302a300506032b6570032100', 'hex');
  if (der.length !== prefix.length + 32 || !der.subarray(0, prefix.length).equals(prefix)) {
    throw new Error('Signing key must be Ed25519');
  }
  return der.subarray(prefix.length);
}

function parseConfiguredPublicKey(value) {
  const text = (value || '').trim();
  const key = Buffer.from(text, 'base64');
  if (key.length !== 32 || key.toString('base64') !== text) {
    throw new Error('SUSHI_UPDATE_PUBLIC_KEY must be a base64 Ed25519 raw public key');
  }
  return key;
}

function verifySigningConfig(privatePem, publicBase64) {
  if (!privatePem) throw new Error('SUSHI_UPDATE_SIGNING_KEY_PEM is missing');
  const privateKey = crypto.createPrivateKey(privatePem);
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Signing key must be Ed25519');
  const configured = parseConfiguredPublicKey(publicBase64);
  if (!rawPublicKey(privateKey).equals(configured)) {
    throw new Error('Sushi signing private key does not match the public key embedded in the app');
  }
  return privateKey;
}

function signManifest(body, privatePem, publicBase64) {
  const privateKey = verifySigningConfig(privatePem, publicBase64);
  if (!Buffer.isBuffer(body) || body.length === 0 || body[body.length - 1] !== 10) {
    throw new Error('Unsigned manifest must be nonempty, end with LF, and have no signature line');
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(body);
  if (/^signature:/m.test(text)) throw new Error('Unsigned manifest must have no signature line');
  const signature = crypto.sign(null, body, privateKey);
  const signed = Buffer.concat([body, Buffer.from(`signature: ${signature.toString('base64')}\n`)]);
  if (signed.length > 16 * 1024) throw new Error('Signed manifest exceeds the updater size limit');
  return signed;
}

if (require.main === module) {
  try {
    const privatePem = process.env.SUSHI_UPDATE_SIGNING_KEY_PEM;
    const publicBase64 = process.env.CATREALM_SUSHI_UPDATE_PUBLIC_KEY;
    const manifestPath = process.argv[2];
    if (manifestPath === '--check-config') {
      verifySigningConfig(privatePem, publicBase64);
    } else if (manifestPath) {
      const signed = signManifest(fs.readFileSync(manifestPath), privatePem, publicBase64);
      fs.writeFileSync(manifestPath, signed);
    } else {
      throw new Error('usage: sign-sushi-manifest.cjs --check-config | MANIFEST_PATH');
    }
  } catch (error) {
    console.error(`Sushi manifest signing failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { rawPublicKey, parseConfiguredPublicKey, verifySigningConfig, signManifest };
