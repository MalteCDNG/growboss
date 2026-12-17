//! Private one-file-per-node interface to the Mosquitto credential watcher.
use std::{
    env, fs,
    io::{self, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

use crate::{Error, Result, id};

pub(super) fn directory() -> PathBuf {
    env::var_os("NODE_CREDENTIALS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("nodes"))
}

fn unavailable(_: io::Error) -> Error {
    Error::new(
        503,
        "NODE_CREDENTIALS_UNAVAILABLE",
        "Die privaten MQTT-Zugangsdaten sind nicht verfügbar.",
    )
}

fn safe_token(token: &str) -> bool {
    token
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

fn path(dir: &Path, key: &str) -> io::Result<PathBuf> {
    if !safe_token(key) || !(1..=64).contains(&key.len()) || !fs::symlink_metadata(dir)?.is_dir() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(dir.join(key))
}

fn private_file(path: &Path) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.permissions().mode() & 0o077 != 0 || meta.len() > 258 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

pub(super) fn create(dir: &Path, key: &str) -> Result<String> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
        .map_err(unavailable)?;
    let dest = path(dir, key).map_err(unavailable)?;
    let tmp = dir.join(format!(".{key}.{}.tmp", id()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(unavailable)?;
    let password = format!(
        "{:032x}{:032x}",
        rand::random::<u128>(),
        rand::random::<u128>()
    );
    // The broker ignores dotfiles. Publish a complete file and never clobber an existing one.
    let result = writeln!(file, "{password}")
        .and_then(|_| file.sync_all())
        .and_then(|_| fs::hard_link(&tmp, dest));
    let _ = fs::remove_file(tmp);
    result.map_err(unavailable)?;
    Ok(password)
}

pub(super) fn read(dir: &Path, key: &str) -> Result<String> {
    let load = || -> io::Result<String> {
        let p = path(dir, key)?;
        private_file(&p)?;
        let content = fs::read_to_string(p)?;
        let secret = content.trim();
        if !(16..=256).contains(&secret.len()) || !safe_token(secret) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(secret.to_owned())
    };
    load().map_err(|_| Error::new(409, "NODE_NOT_MANAGED",
          "Der Node besitzt keine verwendbaren privaten Zugangsdaten. Bitte einen neuen Node einrichten."))
}

/// Hide before committing SQLite. If commit fails, restore without replacing a newer credential.
pub(super) fn revoke(dir: &Path, key: &str, commit: impl FnOnce() -> Result<()>) -> Result<()> {
    let source = path(dir, key).map_err(unavailable)?;
    match private_file(&source) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return commit(),
        Err(e) => return Err(unavailable(e)),
    }
    let hidden = dir.join(format!(".{key}.revoked-{}", id()));
    fs::rename(&source, &hidden).map_err(unavailable)?;
    let result = commit();
    if result.is_err() {
        fs::hard_link(&hidden, source).map_err(unavailable)?;
    }
    fs::remove_file(hidden).map_err(unavailable)?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_are_private_and_recover_after_rollback() {
        let dir = env::temp_dir().join(id());
        let key = "GB-123";
        let password = create(&dir, key).unwrap();
        assert_eq!(read(&dir, key).unwrap(), password);
        assert!(create(&dir, key).is_err());
        assert!(create(&dir, "../wrong").is_err());
        assert!(
            revoke(&dir, key, || {
                assert!(read(&dir, key).is_err());
                Err(Error::bad())
            })
            .is_err()
        );
        assert_eq!(read(&dir, key).unwrap(), password);
        fs::set_permissions(dir.join(key), fs::Permissions::from_mode(0o644)).unwrap();
        assert!(read(&dir, key).is_err());
        assert!(revoke(&dir, key, || Ok(())).is_err());
        fs::set_permissions(dir.join(key), fs::Permissions::from_mode(0o600)).unwrap();
        revoke(&dir, key, || Ok(())).unwrap();
        revoke(&dir, key, || Ok(())).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
