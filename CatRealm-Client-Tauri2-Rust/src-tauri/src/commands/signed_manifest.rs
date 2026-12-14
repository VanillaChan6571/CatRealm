//! Pure publisher-signature boundary, shared with non-Windows unit tests.

use base64::{engine::general_purpose::STANDARD, Engine as _};
use ring::signature::{UnparsedPublicKey, ED25519};

#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn verify_signed_manifest<'a>(
    bytes: &'a [u8],
    public_key_b64: &str,
) -> Result<&'a [u8], String> {
    if public_key_b64.is_empty() {
        return Err("This build has no Sushi publisher verification key; refusing updates.".into());
    }
    if !bytes.ends_with(b"\n") || bytes.len() > 16 * 1024 {
        return Err("Update manifest is missing a valid signature line or is too large.".into());
    }
    let without_final_lf = &bytes[..bytes.len() - 1];
    let signature_start = without_final_lf
        .iter()
        .rposition(|byte| *byte == b'\n')
        .map(|position| position + 1)
        .ok_or_else(|| "Update manifest is missing its signed body.".to_string())?;
    let signed_body = &bytes[..signature_start];
    let signature_line = std::str::from_utf8(&without_final_lf[signature_start..])
        .map_err(|_| "Update manifest signature is malformed.".to_string())?;
    let signature_b64 = signature_line
        .strip_prefix("signature: ")
        .ok_or_else(|| "Update manifest has no publisher signature.".to_string())?;
    let public_key = STANDARD
        .decode(public_key_b64)
        .map_err(|_| "Embedded Sushi publisher key is malformed.".to_string())?;
    let signature = STANDARD
        .decode(signature_b64)
        .map_err(|_| "Update manifest signature is malformed.".to_string())?;
    if public_key.len() != 32 || signature.len() != 64 {
        return Err("Update manifest signature or publisher key has an invalid length.".into());
    }
    UnparsedPublicKey::new(&ED25519, public_key)
        .verify(signed_body, &signature)
        .map_err(|_| "Update manifest publisher signature failed verification.".to_string())?;
    Ok(signed_body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    #[test]
    fn valid_signature_covers_exact_manifest_bytes() {
        let signer = Ed25519KeyPair::from_seed_unchecked(&[7u8; 32]).unwrap();
        let public_key = STANDARD.encode(signer.public_key().as_ref());
        let body = b"version: 2.0.0\r\npath: CatRealm-Sushi_2.0.0_x64-setup.exe\r\n";
        let signed = format!(
            "{}signature: {}\n",
            std::str::from_utf8(body).unwrap(),
            STANDARD.encode(signer.sign(body).as_ref())
        );
        assert_eq!(verify_signed_manifest(signed.as_bytes(), &public_key).unwrap(), body);
        assert!(verify_signed_manifest(signed.replace("2.0.0", "2.0.1").as_bytes(), &public_key).is_err());
        assert!(verify_signed_manifest(body, &public_key).is_err());
        assert!(verify_signed_manifest(signed.as_bytes(), "").is_err());
        let other = Ed25519KeyPair::from_seed_unchecked(&[8u8; 32]).unwrap();
        assert!(verify_signed_manifest(signed.as_bytes(), &STANDARD.encode(other.public_key().as_ref())).is_err());
    }
}
