fn main() {
    println!("cargo:rerun-if-env-changed=BUILD_VERSION");
    let version = std::env::var("BUILD_VERSION").unwrap_or_else(|_| "0.0.0-dev".to_string());
    println!("cargo:rustc-env=BUILD_VERSION={version}");
}
