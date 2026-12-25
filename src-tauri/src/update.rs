//! Updates from inside the app. A release on GitHub carries the disk image; the app downloads it,
//! checks it against the SHA-256 GitHub lists for it, copies the new app next to the running one, and
//! a small script swaps the two once the app has quit and opens the new one.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

const REPO: &str = "jnhnbn01/readdikulus";
const BUNDLE_ID: &str = "app.readdikulus.desktop";
const TIMEOUT: Duration = Duration::from_secs(8);
/// File name of the log the swap leaves, under the temp dir.
pub const LOG_NAME: &str = "readdikulus-update.log";
/// A disk image is tens of megabytes: a slow line needs its time.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(900);
const MAX_IMAGE: u64 = 400 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current: String,
    pub latest: Option<String>,
    pub available: bool,
}

fn client(timeout: Duration) -> Option<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .user_agent(concat!(
            "readdikulus/",
            env!("CARGO_PKG_VERSION"),
            " (AI research reader)"
        ))
        // Redirects are followed so a renamed repository still resolves, but only on GitHub.
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if may_follow(attempt.url(), attempt.previous().len()) {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .connect_timeout(TIMEOUT)
        .timeout(timeout)
        .build()
        .ok()
}

const MAX_HOPS: usize = 10;

/// A redirect is followed only over https to GitHub (its site, API and file hosts), fewer than
/// `MAX_HOPS` times. `hops` counts the URLs already visited.
fn may_follow(url: &reqwest::Url, hops: usize) -> bool {
    hops < MAX_HOPS
        && url.scheme() == "https"
        && matches!(url.host_str(), Some("github.com" | "api.github.com" | "objects.githubusercontent.com" | "release-assets.githubusercontent.com"))
        && url.port().is_none()
}

/// `.../releases/tag/v1.2.3` → `1.2.3`.
fn tag_from_url(url: &str) -> Option<String> {
    let (_, tag) = url.rsplit_once("/releases/tag/")?;
    let tag = tag.split(['?', '#', '/']).next()?.trim();
    let tag = tag.strip_prefix('v').unwrap_or(tag);
    (!tag.is_empty()).then(|| tag.to_string())
}

/// `1.2.3`, `1.2`, `1.2.3-beta.1` → numeric (major, minor, patch). Pre-release and build
/// suffixes are ignored.
/// This version as people see it. Cargo takes only three numbers, so a fourth is written `1.2.3+4`.
pub fn current() -> String {
    env!("CARGO_PKG_VERSION").replacen('+', ".", 1)
}

fn parse_version(v: &str) -> Option<(u64, u64, u64, u64)> {
    let core = v.trim().trim_start_matches('v').split(['-', '+']).next()?;
    let mut parts = core.split('.').map(|p| p.parse::<u64>().ok());
    let major = parts.next()??;
    let minor = parts.next().unwrap_or(Some(0))?;
    let patch = parts.next().unwrap_or(Some(0))?;
    let fix = parts.next().unwrap_or(Some(0))?;
    parts.next().is_none().then_some((major, minor, patch, fix))
}

/// True only when `latest` is strictly newer than `current`.
pub fn is_newer(latest: &str, current: &str) -> bool {
    matches!((parse_version(latest), parse_version(current)), (Some(l), Some(c)) if l > c)
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize, Clone, Debug)]
struct Asset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
    /// `sha256:<hex>`, worked out by GitHub when the file was uploaded.
    #[serde(default)]
    digest: Option<String>,
}

fn latest_release() -> Option<Release> {
    client(TIMEOUT)?
        .get(format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .ok()?
        .error_for_status()
        .ok()?
        .bytes()
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
}

/// `releases/latest` redirects to `releases/tag/<tag>`, without the API's hourly limit; the API is
/// the fallback.
fn latest_tag() -> Option<String> {
    let from_redirect = client(TIMEOUT)?
        .get(format!("https://github.com/{REPO}/releases/latest"))
        .send()
        .ok()
        .and_then(|r| tag_from_url(r.url().as_str()));
    from_redirect.or_else(|| {
        let tag = latest_release()?.tag_name;
        let tag = tag.trim().trim_start_matches('v').to_string();
        (!tag.is_empty()).then_some(tag)
    })
}

/// Whether there is a newer release. Not being able to tell is an error, not "up to date".
pub fn check() -> Result<UpdateInfo, String> {
    let current = current();
    let latest = latest_tag().ok_or("Couldn't check for updates. Check your connection and try again")?;
    let available = is_newer(&latest, &current);
    Ok(UpdateInfo { current, latest: Some(latest), available })
}

/// `<DIR>/Readdikulus.app/Contents/MacOS/openpaper` → `<DIR>`. `None` outside an `.app` bundle.
pub fn install_dir_from_exe(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let app = contents.parent()?;
    let is_app = app
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("app"));
    (macos.file_name()? == "MacOS" && contents.file_name()? == "Contents" && is_app)
        .then(|| app.parent().map(Path::to_path_buf))
        .flatten()
        .filter(|d| !d.as_os_str().is_empty())
}

const DEV_BUILD: &str = "Development builds can't update from inside the app";

/// The release's disk image for this kind of Mac, as `tauri build` names it.
fn image_for<'a>(assets: &'a [Asset], version: &str, arch: &str) -> Option<&'a Asset> {
    let arch = if arch == "x86_64" { "x64" } else { arch };
    let named = |a: &str| assets.iter().find(|x| x.name == format!("Readdikulus_{version}_{a}.dmg"));
    named(arch).or_else(|| named("universal"))
}

fn run(program: &str, args: &[&std::ffi::OsStr]) -> Result<String, String> {
    let out = std::process::Command::new(program).args(args).stdin(std::process::Stdio::null()).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).trim().to_string());
    }
    Err(String::from_utf8_lossy(&out.stderr).trim().chars().take(300).collect())
}

/// Downloads the image into `to`, telling `progress` the percentage, and checks its hash.
fn download(asset: &Asset, to: &Path, progress: &dyn Fn(u32)) -> Result<(), String> {
    let failed = || "Couldn't download the update. Check your connection and try again".to_string();
    let want = asset.digest.as_deref().and_then(|d| d.strip_prefix("sha256:")).ok_or("The update couldn't be verified, so it wasn't installed")?;
    let url = reqwest::Url::parse(&asset.browser_download_url).map_err(|_| failed())?;
    if !may_follow(&url, 0) || asset.size > MAX_IMAGE {
        return Err(failed());
    }
    let mut from = client(DOWNLOAD_TIMEOUT).ok_or_else(failed)?.get(url).send().and_then(|r| r.error_for_status()).map_err(|_| failed())?;
    let mut file = std::fs::File::create(to).map_err(|_| failed())?;
    let mut hash = Sha256::new();
    let mut buf = vec![0u8; 128 * 1024];
    let (mut done, mut told) = (0u64, u32::MAX);
    loop {
        let n = from.read(&mut buf).map_err(|_| failed())?;
        if n == 0 {
            break;
        }
        done += n as u64;
        if done > MAX_IMAGE {
            return Err(failed());
        }
        hash.update(&buf[..n]);
        file.write_all(&buf[..n]).map_err(|_| failed())?;
        let percent = (done * 100 / asset.size.max(1)).min(100) as u32;
        if percent != told {
            told = percent;
            progress(percent);
        }
    }
    let got: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if !got.eq_ignore_ascii_case(want) {
        return Err("The update couldn't be verified, so it wasn't installed".into());
    }
    Ok(())
}

/// Copies the app out of the image to `staged` and makes sure it is this app, whole, in that version.
fn unpack(image: &Path, work: &Path, staged: &Path, version: &str) -> Result<(), String> {
    let mount = work.join("image");
    std::fs::create_dir_all(&mount).map_err(|e| e.to_string())?;
    let damaged = |e: String| format!("Couldn't open the downloaded update: {e}");
    run("/usr/bin/hdiutil", &["attach".as_ref(), "-nobrowse".as_ref(), "-readonly".as_ref(), "-noautoopen".as_ref(), "-mountpoint".as_ref(), mount.as_os_str(), image.as_os_str()]).map_err(damaged)?;
    let copied = run("/usr/bin/ditto", &[mount.join("Readdikulus.app").as_os_str(), staged.as_os_str()]);
    let _ = run("/usr/bin/hdiutil", &["detach".as_ref(), "-force".as_ref(), mount.as_os_str()]);
    copied.map_err(|e| format!("Couldn't write the update next to the app: {e}"))?;
    run("/usr/bin/codesign", &["--verify".as_ref(), "--deep".as_ref(), "--strict".as_ref(), staged.as_os_str()]).map_err(damaged)?;
    let info = staged.join("Contents/Info.plist");
    let read = |key: &str| run("/usr/bin/plutil", &["-extract".as_ref(), key.as_ref(), "raw".as_ref(), "-o".as_ref(), "-".as_ref(), info.as_os_str()]);
    if read("CFBundleIdentifier").as_deref() != Ok(BUNDLE_ID) || read("CFBundleShortVersionString").as_deref() != Ok(version) {
        return Err("The update couldn't be verified, so it wasn't installed".into());
    }
    Ok(())
}

/// Waits for the app to quit, puts the new one in its place, and opens it. When the new one can't be
/// moved in, the old one goes back. Paths come in as arguments, never as part of the script.
const SWAP: &str = r#"
pid=$1; staged=$2; app=$3; work=$4; opener=$5
for _ in $(seq 1 300); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
if kill -0 "$pid" 2>/dev/null; then echo "the app is still running"; rm -rf "$work"; exit 1; fi
if mv "$app" "$work/old.app"; then
  mv "$staged" "$app" || { echo "couldn't move the update in"; mv "$work/old.app" "$app"; }
else
  echo "couldn't move the old app away"
fi
"$opener" "$app"
[ -d "$app" ] && rm -rf "$work"
"#;

fn swap(pid: u32, staged: &Path, app: &Path, work: &Path, opener: &str, log: &Path) -> Result<std::process::Child, String> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    let out = std::fs::File::create(log).map_err(|_| "Couldn't create the update log".to_string())?;
    let err = out.try_clone().map_err(|_| "Couldn't create the update log".to_string())?;
    Command::new("/bin/bash")
        .args(["-c", SWAP, "readdikulus-update"])
        .arg(pid.to_string())
        .args([staged, app, work])
        .arg(opener)
        .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(out)
        .stderr(err)
        // It outlives the app.
        .process_group(0)
        .spawn()
        .map_err(|_| "Couldn't start the update".to_string())
}

/// Gets the newest release ready beside the running app and leaves the script waiting that swaps them.
/// The caller quits the app when this returns.
pub fn install_latest(exe: &Path, log: &Path, progress: &dyn Fn(u32)) -> Result<(), String> {
    let dir = install_dir_from_exe(exe).ok_or(DEV_BUILD)?;
    let app = exe.ancestors().nth(3).ok_or(DEV_BUILD)?;
    let release = latest_release().ok_or("Couldn't check for updates. Check your connection and try again")?;
    let (major, minor, patch, fix) = parse_version(&release.tag_name).ok_or("No newer release found")?;
    let version = format!("{major}.{minor}.{patch}") + &if fix > 0 { format!(".{fix}") } else { String::new() };
    if !is_newer(&version, &current()) {
        return Err("No newer release found".into());
    }
    let image = image_for(&release.assets, &version, std::env::consts::ARCH).ok_or("This release has no download for this Mac")?;
    // On the same disk as the app, so the swap is a rename.
    let work = dir.join(".readdikulus-update");
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir(&work).map_err(|_| "Can't write to the folder the app is in. Move Readdikulus to Applications and try again".to_string())?;
    let staged = work.join("new.app");
    let ready = (|| {
        let file = work.join("update.dmg");
        download(image, &file, progress)?;
        unpack(&file, &work, &staged, &version)?;
        let _ = std::fs::remove_file(&file);
        swap(std::process::id(), &staged, app, &work, "/usr/bin/open", log).map(|_| ())
    })();
    if ready.is_err() {
        let _ = std::fs::remove_dir_all(&work);
    }
    ready
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_tag_from_url() {
        assert_eq!(
            tag_from_url("https://github.com/sionic-ai/openpaper/releases/tag/v0.1.2").as_deref(),
            Some("0.1.2")
        );
        assert_eq!(
            tag_from_url("/sionic-ai/openpaper/releases/tag/0.2.0?x=1").as_deref(),
            Some("0.2.0")
        );
        assert_eq!(
            tag_from_url("https://github.com/sionic-ai/openpaper/releases"),
            None
        );
    }

    #[test]
    fn reads_tag_from_followed_final_url() {
        // What `Response::url()` holds after following releases/latest, also across a rename.
        for final_url in [
            "https://github.com/sionic-ai/openpaper/releases/tag/v0.2.0",
            "https://github.com/someone/renamed-repo/releases/tag/v0.2.0#notes",
        ] {
            let url = url::Url::parse(final_url).unwrap();
            assert_eq!(tag_from_url(url.as_str()).as_deref(), Some("0.2.0"));
        }
        // Without any release GitHub lands on the releases list: no tag, so the API is tried.
        let url = url::Url::parse("https://github.com/sionic-ai/openpaper/releases").unwrap();
        assert_eq!(tag_from_url(url.as_str()), None);
    }

    #[test]
    fn redirects_stay_on_github() {
        let u = |s: &str| reqwest::Url::parse(s).unwrap();
        assert!(may_follow(
            &u("https://github.com/sionic-ai/openpaper/releases/tag/v0.2.0"),
            1
        ));
        assert!(may_follow(
            &u("https://api.github.com/repositories/1/releases/latest"),
            1
        ));
        for bad in [
            "http://github.com/x/y/releases/tag/v1",
            "https://evil.example/x/releases/tag/v1",
            "https://github.com.evil.example/x",
            "https://raw.githubusercontent.com/x",
            "https://github.com:8443/x/releases/tag/v1",
            "file:///etc/passwd",
        ] {
            assert!(!may_follow(&u(bad), 1), "{bad}");
        }
        assert!(may_follow(&u("https://github.com/x"), MAX_HOPS - 1));
        assert!(!may_follow(&u("https://github.com/x"), MAX_HOPS));
    }

    #[test]
    fn compares_versions_numerically() {
        assert!(is_newer("0.1.10", "0.1.9"));
        assert!(is_newer("1.0", "0.9.9"));
        assert!(!is_newer("0.1.2", "0.1.2"));
        assert!(!is_newer("0.1.1", "0.1.2"));
        assert!(!is_newer("0.1.2-beta", "0.1.2"));
        assert!(is_newer("v0.2.0-rc.1", "0.1.2"));
        assert!(!is_newer("garbage", "0.1.2"));
        assert!(is_newer("1.3.7.1", "1.3.7") && is_newer("1.3.7.2", "1.3.7.1") && is_newer("1.3.8", "1.3.7.1"));
        assert!(!is_newer("1.3.7", "1.3.7.1") && !is_newer("1.3.7.1", "1.3.7.1"));
        assert!(!is_newer("1.2.3.4.5", "0.1.2"));
    }

    /// The updater compares the bundle's version with the release's, so the bundle has to say it.
    #[test]
    fn the_bundle_names_this_version() {
        let plist = include_str!("../Info.plist");
        let named = |key: &str| plist.contains(&format!("<key>{key}</key>\n  <string>{}</string>", current()));
        assert!(named("CFBundleShortVersionString") && named("CFBundleVersion"), "{}", current());
    }

    #[test]
    fn install_dir_needs_app_bundle() {
        assert_eq!(
            install_dir_from_exe(Path::new(
                "/Applications/OpenPaper.app/Contents/MacOS/openpaper"
            )),
            Some(PathBuf::from("/Applications"))
        );
        assert_eq!(
            install_dir_from_exe(Path::new(
                "/Users/me/Applications/OpenPaper.app/Contents/MacOS/openpaper"
            )),
            Some(PathBuf::from("/Users/me/Applications"))
        );
        assert_eq!(
            install_dir_from_exe(Path::new("/x/openpaper/src-tauri/target/debug/openpaper")),
            None
        );
        assert_eq!(
            install_dir_from_exe(Path::new(
                "/Applications/OpenPaper/Contents/MacOS/openpaper"
            )),
            None
        );
        assert_eq!(
            install_dir_from_exe(Path::new("OpenPaper.app/Contents/MacOS/openpaper")),
            None
        );
    }

    #[test]
    fn dev_build_cannot_self_update() {
        let log = std::env::temp_dir().join("readdikulus-update-test.log");
        // Said before any network call.
        assert_eq!(install_latest(Path::new("/x/target/debug/openpaper"), &log, &|_| ()).unwrap_err(), DEV_BUILD);
    }

    #[test]
    fn takes_the_image_for_this_mac() {
        let asset = |name: &str| Asset { name: name.into(), browser_download_url: String::new(), size: 1, digest: None };
        let all = [asset("notes.txt"), asset("Readdikulus_1.4.0_aarch64.dmg"), asset("Readdikulus_1.4.0_x64.dmg")];
        assert_eq!(image_for(&all, "1.4.0", "aarch64").unwrap().name, "Readdikulus_1.4.0_aarch64.dmg");
        assert_eq!(image_for(&all, "1.4.0", "x86_64").unwrap().name, "Readdikulus_1.4.0_x64.dmg");
        assert!(image_for(&all, "1.4.1", "aarch64").is_none() && image_for(&all[..1], "1.4.0", "aarch64").is_none());
    }

    /// A folder with an "app" and its replacement, in a path with a space and a quote.
    fn two_apps(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("readdikulus it's {name} {}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (app, work) = (dir.join("Readdikulus.app"), dir.join(".readdikulus-update"));
        std::fs::create_dir_all(&app).unwrap();
        std::fs::create_dir_all(work.join("new.app")).unwrap();
        std::fs::write(app.join("v"), "old").unwrap();
        std::fs::write(work.join("new.app/v"), "new").unwrap();
        (dir, app, work)
    }

    #[test]
    fn swaps_the_app_once_it_has_quit() {
        let (dir, app, work) = two_apps("swap");
        let mut running = std::process::Command::new("/bin/sleep").arg("0.6").spawn().unwrap();
        let mut script = swap(running.id(), &work.join("new.app"), &app, &work, "/usr/bin/true", &dir.join("log")).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(std::fs::read_to_string(app.join("v")).unwrap(), "old");
        running.wait().unwrap();
        assert!(script.wait().unwrap().success());
        assert_eq!(std::fs::read_to_string(app.join("v")).unwrap(), "new");
        assert!(!work.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_old_app_stays_when_the_new_one_cannot_be_moved_in() {
        let (dir, app, work) = two_apps("back");
        let mut gone = std::process::Command::new("/usr/bin/true").spawn().unwrap();
        gone.wait().unwrap();
        swap(gone.id(), &work.join("missing.app"), &app, &work, "/usr/bin/true", &dir.join("log")).unwrap().wait().unwrap();
        assert_eq!(std::fs::read_to_string(app.join("v")).unwrap(), "old");
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Downloads the newest release for real and unpacks it: `cargo test -- --ignored live_release`.
    #[test]
    #[ignore]
    fn live_release() {
        let release = latest_release().expect("a release");
        assert_eq!(latest_tag().unwrap(), release.tag_name.trim_start_matches('v'));
        let version = release.tag_name.trim_start_matches('v').to_string();
        let image = image_for(&release.assets, &version, std::env::consts::ARCH).expect("an image");
        let work = std::env::temp_dir().join(format!("readdikulus-live-{}", std::process::id()));
        std::fs::create_dir_all(&work).unwrap();
        download(image, &work.join("update.dmg"), &|_| ()).unwrap();
        unpack(&work.join("update.dmg"), &work, &work.join("new.app"), &version).unwrap();
        assert!(work.join("new.app/Contents/MacOS/openpaper").exists());
        assert!(unpack(&work.join("update.dmg"), &work, &work.join("other.app"), "0.0.1").is_err());
        let wrong = Asset { digest: Some(format!("sha256:{}", "0".repeat(64))), ..image.clone() };
        assert!(download(&wrong, &work.join("wrong.dmg"), &|_| ()).unwrap_err().contains("verified"));
        std::fs::remove_dir_all(work).unwrap();
    }
}
