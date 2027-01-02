fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_pdfkit_macos();
    }
    tauri_build::build()
}

fn build_pdfkit_macos() {
    println!("cargo:rerun-if-changed=src/pdfkit_macos.m");
    println!("cargo:rerun-if-changed=src/glass_macos.m");
    println!("cargo:rerun-if-changed=src/keychain_macos.m");
    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR");
    let pdf_obj = format!("{out_dir}/pdfkit_macos.o");
    let glass_obj = format!("{out_dir}/glass_macos.o");
    let keychain_obj = format!("{out_dir}/keychain_macos.o");
    let lib = format!("{out_dir}/libpdfkit_macos.a");

    for (src, obj) in [
        ("src/pdfkit_macos.m", &pdf_obj),
        ("src/glass_macos.m", &glass_obj),
        ("src/keychain_macos.m", &keychain_obj),
    ] {
        let mut clang = std::process::Command::new("clang");
        clang.args(["-c", "-fobjc-arc", "-O2", "-Wall"]);
        match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
            Ok("aarch64") => {
                clang.args(["-arch", "arm64"]);
            }
            Ok("x86_64") => {
                clang.args(["-arch", "x86_64"]);
            }
            _ => {}
        }
        clang.args([src, "-o", obj]);
        let status = clang.status().expect("failed to invoke clang");
        assert!(status.success(), "clang failed to compile {src}");
    }

    let status = std::process::Command::new("ar")
        .args(["rcs", &lib, &pdf_obj, &glass_obj, &keychain_obj])
        .status()
        .expect("failed to invoke ar");
    assert!(status.success(), "ar failed to build libpdfkit_macos.a");

    println!("cargo:rustc-link-search=native={out_dir}");
    println!("cargo:rustc-link-lib=static=pdfkit_macos");
    println!("cargo:rustc-link-lib=framework=PDFKit");
    println!("cargo:rustc-link-lib=framework=Foundation");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=QuartzCore");
    println!("cargo:rustc-link-lib=framework=ImageIO");
    println!("cargo:rustc-link-lib=framework=Security");
}
