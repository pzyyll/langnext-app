use std::process::Command;

// ONNX Runtime's Apple Silicon CoreML code calls Clang's availability helpers. With LTO
// the linker cannot find `___isPlatformVersionAtLeast` on GitHub's macOS runners, so link
// the compiler runtime explicitly. See pykeio/ort#681.
fn main() {
    if std::env::var("TARGET").as_deref() != Ok("aarch64-apple-darwin") {
        return;
    }
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    let output = Command::new("xcrun")
        .args(["clang", "--print-search-dirs"])
        .output()
        .expect("locate clang");
    assert!(output.status.success(), "clang --print-search-dirs failed");
    let text = String::from_utf8(output.stdout).expect("clang search paths are UTF-8");
    let line = text
        .lines()
        .find_map(|line| line.strip_prefix("libraries: ="))
        .expect("clang did not report its library search path");
    let runtime = std::path::Path::new(line.split(':').next().unwrap()).join("lib/darwin");
    assert!(
        runtime.join("libclang_rt.osx.a").is_file(),
        "missing Clang runtime at {}",
        runtime.display()
    );
    println!("cargo:rustc-link-search=native={}", runtime.display());
    println!("cargo:rustc-link-lib=static=clang_rt.osx");
}
