//! Local encrypted credential vault (`secrets.vault`, mode `0600`) with zero macOS Keychain prompts.
//!
//! Uses a machine-and-user-bound key derived via iterated SHA-256 + Encrypt-then-MAC (SHA-256 CTR +
//! HMAC-SHA256) so ad-hoc signed macOS builds never trigger repeated Keychain login dialogs across
//! launches or updates, while keeping API keys and WebDAV passwords encrypted at rest.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub const ACCOUNT_LLM_KEYS: &str = "llm_keys_json";
pub const ACCOUNT_ZOTERO_KEY: &str = "zotero_api_key";
pub const ACCOUNT_WEBDAV_PASS: &str = "zotero_webdav_password";

const VAULT_FILE: &str = "secrets.vault";
const VAULT_VERSION: u8 = 1;
const KDF_ROUNDS: u32 = 16_000;

#[cfg(all(target_os = "macos", not(test)))]
unsafe extern "C" {
    fn readdikulus_machine_uuid() -> *mut std::ffi::c_char;
    fn readdikulus_keychain_has_item(account: *const std::ffi::c_char) -> i32;
    fn readdikulus_keychain_get(account: *const std::ffi::c_char) -> *mut std::ffi::c_char;
    fn readdikulus_keychain_delete(account: *const std::ffi::c_char) -> i32;
    fn readdikulus_keychain_free(ptr: *mut std::ffi::c_char);
}

static VAULT_DIR: OnceLock<PathBuf> = OnceLock::new();
static VAULT_LOCK: OnceLock<Mutex<Option<HashMap<String, String>>>> = OnceLock::new();

fn vault_cache() -> &'static Mutex<Option<HashMap<String, String>>> {
    VAULT_LOCK.get_or_init(|| Mutex::new(None))
}

/// Initializes the encrypted local vault in `app_data` and silently migrates any legacy plaintext
/// secret files (`keys.json`, `zotero_key.json`, `zotero_webdav_pass.json`) with zero prompts.
pub fn init(app_data: &Path) {
    let _ = VAULT_DIR.set(app_data.to_path_buf());
    let _ = migrate_plaintext_secrets(app_data);
}

/// True when encrypted vault storage is active (disabled in unrelated unit tests until `init`).
pub fn is_active() -> bool {
    VAULT_DIR.get().is_some()
}

fn machine_seed() -> Vec<u8> {
    let mut seed = Vec::with_capacity(96);
    seed.extend_from_slice(b"app.readdikulus.desktop.vault.v1:");
    #[cfg(all(target_os = "macos", not(test)))]
    {
        let ptr = unsafe { readdikulus_machine_uuid() };
        if !ptr.is_null() {
            let s = unsafe { std::ffi::CStr::from_ptr(ptr) }.to_bytes();
            seed.extend_from_slice(s);
            unsafe { readdikulus_keychain_free(ptr) };
        }
    }
    if let Ok(user) = std::env::var("USER") {
        seed.push(b':');
        seed.extend_from_slice(user.as_bytes());
    }
    if let Ok(home) = std::env::var("HOME") {
        seed.push(b':');
        seed.extend_from_slice(home.as_bytes());
    }
    seed
}

fn derive_keys(seed: &[u8], salt: &[u8; 16]) -> ([u8; 32], [u8; 32]) {
    let mut h = Sha256::new();
    h.update(seed);
    h.update(salt);
    let mut master: [u8; 32] = h.finalize().into();
    for round in 0..KDF_ROUNDS {
        let mut r = Sha256::new();
        r.update(master);
        r.update(salt);
        r.update(round.to_be_bytes());
        master = r.finalize().into();
    }
    let mut eh = Sha256::new();
    eh.update(master);
    eh.update(b"enc");
    let enc_key: [u8; 32] = eh.finalize().into();

    let mut mh = Sha256::new();
    mh.update(master);
    mh.update(b"mac");
    let mac_key: [u8; 32] = mh.finalize().into();
    (enc_key, mac_key)
}

fn hmac_sha256(key: &[u8; 32], data: &[u8]) -> [u8; 32] {
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..32 {
        ipad[i] ^= key[i];
        opad[i] ^= key[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    outer.finalize().into()
}

fn ct_eq(a: &[u8; 32], b: &[u8; 32]) -> bool {
    let mut diff = 0u8;
    for i in 0..32 {
        diff |= a[i] ^ b[i];
    }
    diff == 0
}

fn xor_keystream(enc_key: &[u8; 32], nonce: &[u8; 16], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    for (idx, chunk) in data.chunks(32).enumerate() {
        let mut h = Sha256::new();
        h.update(enc_key);
        h.update(nonce);
        h.update((idx as u32).to_be_bytes());
        let block = h.finalize();
        for (b, k) in chunk.iter().zip(block.iter()) {
            out.push(b ^ k);
        }
    }
    out
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut buf = [0u8; N];
    let mut f = std::fs::File::open("/dev/urandom")
        .map_err(|_| "Couldn't read system entropy source".to_string())?;
    f.read_exact(&mut buf)
        .map_err(|_| "Couldn't generate random bytes".to_string())?;
    Ok(buf)
}

#[derive(Serialize, Deserialize)]
struct VaultEnvelope {
    v: u8,
    salt: String,
    nonce: String,
    ct: String,
    mac: String,
}

fn encrypt_map(map: &HashMap<String, String>, seed: &[u8]) -> Result<Vec<u8>, String> {
    let plaintext = serde_json::to_vec(map).map_err(|_| "Couldn't serialize vault".to_string())?;
    let salt: [u8; 16] = random_bytes()?;
    let nonce: [u8; 16] = random_bytes()?;
    let (enc_key, mac_key) = derive_keys(seed, &salt);
    let ct = xor_keystream(&enc_key, &nonce, &plaintext);

    let mut mac_input = Vec::with_capacity(1 + 16 + 16 + ct.len());
    mac_input.push(VAULT_VERSION);
    mac_input.extend_from_slice(&salt);
    mac_input.extend_from_slice(&nonce);
    mac_input.extend_from_slice(&ct);
    let mac = hmac_sha256(&mac_key, &mac_input);

    let b64 = base64::engine::general_purpose::STANDARD;
    let env = VaultEnvelope {
        v: VAULT_VERSION,
        salt: b64.encode(salt),
        nonce: b64.encode(nonce),
        ct: b64.encode(&ct),
        mac: b64.encode(mac),
    };
    serde_json::to_vec(&env).map_err(|_| "Couldn't encode vault envelope".to_string())
}

fn decrypt_map(bytes: &[u8], seed: &[u8]) -> Result<HashMap<String, String>, String> {
    let env: VaultEnvelope =
        serde_json::from_slice(bytes).map_err(|_| "Corrupted vault envelope".to_string())?;
    if env.v != VAULT_VERSION {
        return Err("Unsupported vault version".into());
    }
    let b64 = base64::engine::general_purpose::STANDARD;
    let salt_v = b64.decode(&env.salt).map_err(|_| "Invalid vault salt")?;
    let nonce_v = b64.decode(&env.nonce).map_err(|_| "Invalid vault nonce")?;
    let ct = b64.decode(&env.ct).map_err(|_| "Invalid vault ciphertext")?;
    let mac_v = b64.decode(&env.mac).map_err(|_| "Invalid vault mac")?;
    let salt: [u8; 16] = salt_v.try_into().map_err(|_| "Invalid vault salt length")?;
    let nonce: [u8; 16] = nonce_v
        .try_into()
        .map_err(|_| "Invalid vault nonce length")?;
    let mac: [u8; 32] = mac_v.try_into().map_err(|_| "Invalid vault mac length")?;

    let (enc_key, mac_key) = derive_keys(seed, &salt);
    let mut mac_input = Vec::with_capacity(1 + 16 + 16 + ct.len());
    mac_input.push(VAULT_VERSION);
    mac_input.extend_from_slice(&salt);
    mac_input.extend_from_slice(&nonce);
    mac_input.extend_from_slice(&ct);
    let expected = hmac_sha256(&mac_key, &mac_input);
    if !ct_eq(&mac, &expected) {
        return Err("Vault integrity check failed".into());
    }

    let pt = xor_keystream(&enc_key, &nonce, &ct);
    serde_json::from_slice(&pt).map_err(|_| "Couldn't decode vault payload".to_string())
}

fn write_vault_file(dir: &Path, map: &HashMap<String, String>) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|_| "Couldn't create app data folder".to_string())?;
    let path = dir.join(VAULT_FILE);
    let tmp = dir.join(format!("{VAULT_FILE}.tmp"));
    let encoded = encrypt_map(map, &machine_seed())?;
    std::fs::write(&tmp, &encoded).map_err(|_| "Couldn't write encrypted vault".to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, &path).map_err(|_| "Couldn't save encrypted vault".to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn load_vault_map(dir: &Path) -> HashMap<String, String> {
    let path = dir.join(VAULT_FILE);
    let Ok(bytes) = std::fs::read(&path) else {
        return HashMap::new();
    };
    decrypt_map(&bytes, &machine_seed()).unwrap_or_default()
}

fn with_vault<R>(f: impl FnOnce(&Path, &mut HashMap<String, String>) -> R) -> Option<R> {
    let dir = VAULT_DIR.get()?;
    let mut guard = vault_cache().lock().ok()?;
    let map = guard.get_or_insert_with(|| load_vault_map(dir));
    Some(f(dir, map))
}

pub fn get_secret(account: &str) -> Option<String> {
    with_vault(|_, map| map.get(account).filter(|s| !s.is_empty()).cloned()).flatten()
}

pub fn set_secret(account: &str, secret: &str) -> Result<(), String> {
    let res = with_vault(|dir, map| {
        if secret.is_empty() {
            map.remove(account);
        } else {
            map.insert(account.to_string(), secret.to_string());
        }
        write_vault_file(dir, map)
    });
    match res {
        Some(r) => r,
        None => Err("Encrypted vault not initialized".into()),
    }
}

pub fn delete_secret(account: &str) -> Result<(), String> {
    let res = with_vault(|dir, map| {
        if map.remove(account).is_some() {
            write_vault_file(dir, map)
        } else {
            Ok(())
        }
    });
    match res {
        Some(r) => r,
        None => Ok(()),
    }
}

/// Checks (with ZERO macOS Keychain password prompts) how many legacy Keychain items exist from
/// v0.9.5–v0.9.7 that haven't been imported into `secrets.vault` yet.
#[cfg(all(target_os = "macos", not(test)))]
fn legacy_keychain_accounts() -> Vec<&'static str> {
    let mut out = Vec::new();
    for acc in [ACCOUNT_LLM_KEYS, ACCOUNT_ZOTERO_KEY, ACCOUNT_WEBDAV_PASS] {
        if get_secret(acc).is_some() {
            continue;
        }
        if let Ok(c_acc) = std::ffi::CString::new(acc) {
            if unsafe { readdikulus_keychain_has_item(c_acc.as_ptr()) } != 0 {
                out.push(acc);
            }
        }
    }
    out
}

#[cfg(not(all(target_os = "macos", not(test))))]
fn legacy_keychain_accounts() -> Vec<&'static str> {
    Vec::new()
}

/// User-triggered one-time import from legacy macOS Keychain into the local encrypted vault,
/// removing the old Keychain items afterward so macOS never prompts again.
#[cfg(all(target_os = "macos", not(test)))]
pub fn import_legacy_keychain() -> Result<usize, String> {
    let mut imported = 0usize;
    for acc in [ACCOUNT_LLM_KEYS, ACCOUNT_ZOTERO_KEY, ACCOUNT_WEBDAV_PASS] {
        let Ok(c_acc) = std::ffi::CString::new(acc) else {
            continue;
        };
        if unsafe { readdikulus_keychain_has_item(c_acc.as_ptr()) } == 0 {
            continue;
        }
        let ptr = unsafe { readdikulus_keychain_get(c_acc.as_ptr()) };
        if !ptr.is_null() {
            let s = unsafe { std::ffi::CStr::from_ptr(ptr) }
                .to_string_lossy()
                .into_owned();
            unsafe { readdikulus_keychain_free(ptr) };
            if !s.is_empty() {
                set_secret(acc, &s)?;
                let _ = unsafe { readdikulus_keychain_delete(c_acc.as_ptr()) };
                imported += 1;
            }
        }
    }
    Ok(imported)
}

#[cfg(not(all(target_os = "macos", not(test))))]
pub fn import_legacy_keychain() -> Result<usize, String> {
    Ok(0)
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KeychainStatus {
    pub active: bool,
    pub stored_accounts: Vec<String>,
    pub plaintext_files_remaining: usize,
    pub legacy_keychain_count: usize,
}

/// Losslessly migrates legacy plaintext secret files (`keys.json`, `zotero_key.json`,
/// `zotero_webdav_pass.json`) into the encrypted local vault (`secrets.vault`, mode `0600`).
pub fn migrate_plaintext_secrets(app_data: &Path) -> usize {
    if !is_active() {
        return 0;
    }
    let mut migrated = 0usize;

    let keys_path = app_data.join("keys.json");
    if let Ok(bytes) = std::fs::read(&keys_path) {
        if let Ok(map) = serde_json::from_slice::<HashMap<String, String>>(&bytes) {
            let non_empty: HashMap<String, String> = map
                .into_iter()
                .filter(|(_, v)| !v.trim().is_empty())
                .collect();
            if non_empty.is_empty() {
                let _ = std::fs::remove_file(&keys_path);
            } else {
                let mut merged: HashMap<String, String> = get_secret(ACCOUNT_LLM_KEYS)
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default();
                for (k, v) in non_empty {
                    merged.entry(k).or_insert(v);
                }
                if let Ok(json) = serde_json::to_string(&merged) {
                    if set_secret(ACCOUNT_LLM_KEYS, &json).is_ok()
                        && get_secret(ACCOUNT_LLM_KEYS).as_deref() == Some(json.as_str())
                    {
                        let _ = std::fs::remove_file(&keys_path);
                        migrated += 1;
                    }
                }
            }
        }
    }

    let zkey_path = app_data.join("zotero_key.json");
    if let Ok(bytes) = std::fs::read(&zkey_path) {
        if let Ok(val) = serde_json::from_slice::<String>(&bytes) {
            let trimmed = val.trim();
            if trimmed.is_empty() || get_secret(ACCOUNT_ZOTERO_KEY).is_some() {
                let _ = std::fs::remove_file(&zkey_path);
            } else if set_secret(ACCOUNT_ZOTERO_KEY, trimmed).is_ok()
                && get_secret(ACCOUNT_ZOTERO_KEY).as_deref() == Some(trimmed)
            {
                let _ = std::fs::remove_file(&zkey_path);
                migrated += 1;
            }
        }
    }

    let wpass_path = app_data.join("zotero_webdav_pass.json");
    if let Ok(bytes) = std::fs::read(&wpass_path) {
        if let Ok(val) = serde_json::from_slice::<String>(&bytes) {
            if val.is_empty() || get_secret(ACCOUNT_WEBDAV_PASS).is_some() {
                let _ = std::fs::remove_file(&wpass_path);
            } else if set_secret(ACCOUNT_WEBDAV_PASS, &val).is_ok()
                && get_secret(ACCOUNT_WEBDAV_PASS).as_deref() == Some(val.as_str())
            {
                let _ = std::fs::remove_file(&wpass_path);
                migrated += 1;
            }
        }
    }

    migrated
}

pub fn status(app_data: &Path) -> KeychainStatus {
    let mut stored_accounts = Vec::new();
    for acc in [ACCOUNT_LLM_KEYS, ACCOUNT_ZOTERO_KEY, ACCOUNT_WEBDAV_PASS] {
        if get_secret(acc).is_some() {
            stored_accounts.push(acc.to_string());
        }
    }
    let plaintext_files_remaining = ["keys.json", "zotero_key.json", "zotero_webdav_pass.json"]
        .iter()
        .filter(|f| app_data.join(f).is_file())
        .count();
    let legacy_keychain_count = legacy_keychain_accounts().len();
    KeychainStatus {
        active: is_active(),
        stored_accounts,
        plaintext_files_remaining,
        legacy_keychain_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_encrypt_decrypt_roundtrip_and_tamper_detection() {
        let mut map = HashMap::new();
        map.insert(ACCOUNT_ZOTERO_KEY.into(), "zot-secret-12345".into());
        map.insert(ACCOUNT_WEBDAV_PASS.into(), "p@ssw0rd!".into());
        let seed = b"unit-test-seed";

        let enc = encrypt_map(&map, seed).unwrap();
        let dec = decrypt_map(&enc, seed).unwrap();
        assert_eq!(dec, map);

        // Wrong seed must fail integrity check.
        assert!(decrypt_map(&enc, b"other-seed").is_err());

        // Tampered ciphertext must fail integrity check.
        let mut env: VaultEnvelope = serde_json::from_slice(&enc).unwrap();
        let mut ct = base64::engine::general_purpose::STANDARD
            .decode(&env.ct)
            .unwrap();
        ct[0] ^= 0xff;
        env.ct = base64::engine::general_purpose::STANDARD.encode(&ct);
        let tampered = serde_json::to_vec(&env).unwrap();
        assert!(decrypt_map(&tampered, seed).is_err());
    }
}
