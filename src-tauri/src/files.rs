//! Writing files so that none is ever left half written, and locks that outlive a mistake.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard};

/// A lock someone panicked with is still a lock. What it guards here are files that are whole or not there at all, and caches;
/// refusing it from then on would only keep everything that follows from being saved.
pub trait Held<T> {
    fn held(&self) -> MutexGuard<'_, T>;
}
impl<T> Held<T> for Mutex<T> {
    fn held(&self) -> MutexGuard<'_, T> {
        self.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// A name beside `path` of its own, so that two who write at once don't write into the same file.
fn beside(path: &Path) -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    path.with_extension(format!("{}-{}.tmp", std::process::id(), N.fetch_add(1, Ordering::Relaxed)))
}

fn put(path: &Path, bytes: &[u8], sync: bool, private: bool) -> std::io::Result<()> {
    let tmp = beside(path);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    if private {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let write = || {
        let mut f = opts.open(&tmp)?;
        f.write_all(bytes)?;
        if sync {
            f.sync_all()?;
        }
        std::fs::rename(&tmp, path)
    };
    write().inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// The new file whole, or the old one as it was.
pub fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    put(path, bytes, false, false)
}

/// For what someone wrote: it is on the disk, not only on its way there, before the old file gives way.
pub fn write_lasting(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    put(path, bytes, true, false)
}

/// For settings and secrets: lasting, and for the owner's eyes only. Makes the folder when it isn't there.
pub fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    put(path, bytes, true, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn many_writers_leave_one_whole_file_and_nothing_else() {
        let dir = std::env::temp_dir().join(format!("rd-files-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.distill.json");
        std::thread::scope(|s| {
            for n in 0..8u8 {
                let path = &path;
                s.spawn(move || (0..40).for_each(|i| if i % 2 == 0 { write_whole(path, &vec![n; 50_000]).unwrap() } else { write_lasting(path, &vec![n; 50_000]).unwrap() }));
            }
        });
        let got = std::fs::read(&path).unwrap();
        assert!(got.len() == 50_000 && got.iter().all(|b| *b == got[0]));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        assert!(write_whole(&dir.join("none/x.json"), b"1").is_err());
        write_private(&dir.join("made/secret"), b"1").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dir.join("made/secret")).unwrap().permissions().mode() & 0o777, 0o600);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_lock_outlives_a_panic() {
        let m = Mutex::new(1);
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _g = m.lock().unwrap();
            panic!("on purpose");
        }));
        assert!(m.is_poisoned());
        *m.held() += 1;
        assert_eq!(*m.held(), 2);
    }
}
