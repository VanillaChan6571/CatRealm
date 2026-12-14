# Sushi Windows update signing

Sushi verifies the Ed25519 signature on the exact bytes of each
`latest-sushi.yml` or `dev-sushi.yml` body before using its version, installer
name or SHA-512 hash. A signed manifest has `signature: BASE64` as its final
line. The release workflow uploads the installer first and publishes the signed
manifest last. The publisher private key must stay separate from the download
servers and Git checkout.

## One-time publisher setup

On a trusted operator machine, generate a new key and keep the PEM in a secure
key store. Never place the private key in the repository or on Neko/EU:

```bash
openssl genpkey -algorithm Ed25519 -out sushi-update-signing.pem
node -e "const c=require('node:crypto'),f=require('node:fs');const der=c.createPublicKey(c.createPrivateKey(f.readFileSync(process.argv[1]))).export({type:'spki',format:'der'});console.log(der.subarray(-32).toString('base64'))" sushi-update-signing.pem
```

Set GitHub Actions **repository variable** `SUSHI_UPDATE_PUBLIC_KEY` to the
printed base64 public key, and **secret** `SUSHI_UPDATE_SIGNING_KEY_PEM` to the
complete PEM including its BEGIN/END lines. Only maintainers authorized to
publish updates should be able to change the signing workflow or those values.
The workflow checks that the keys match before building on `main`, embeds the
public key in the Rust binary and signs each published channel manifest. A
missing or mismatched key fails the `main` build and the updater refuses an
unsigned manifest.

Run `node --test tools/sign-sushi-manifest.test.cjs` and the Windows Rust tests
before the first signed release. Inspect the built app and the published
manifest, then distribute the first verifying build through a trusted channel.
Already installed Sushi versions do not contain the new verifying key, so their
first update remains subject to the old download-origin trust model. Once the
verifying build is installed, future update manifests require the publisher
signature. Keep the old public key in already shipped clients until a planned
key rotation path is implemented.
