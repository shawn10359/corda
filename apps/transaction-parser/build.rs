use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-env-changed=TRANSACTION_PARSER_IDL_DIR");
    let manifest_dir =
        PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("Cargo sets CARGO_MANIFEST_DIR"));
    let source = env::var_os("TRANSACTION_PARSER_IDL_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| manifest_dir.join("../../target/idl"));
    let output = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo sets OUT_DIR"));
    // Local/CI builds use generated workspace IDLs; deployment builds supply
    // the artifacts from their program build. Program addresses are not used.
    for program in ["rbac", "vault"] {
        let path = source.join(format!("{program}.json"));
        println!("cargo:rerun-if-changed={}", path.display());
        let bytes = fs::read(&path).unwrap_or_else(|error| {
            panic!(
                "Could not read {}: {error}. Generate the Vault/RBAC IDLs with \
                 ./scripts/build-idls.sh or set TRANSACTION_PARSER_IDL_DIR to their directory.",
                path.display()
            )
        });
        let idl: serde_json::Value =
            serde_json::from_slice(&bytes).expect("bundled IDL must be valid JSON");
        assert_eq!(
            idl["metadata"]["name"].as_str(),
            Some(program),
            "IDL program name does not match its filename"
        );
        fs::write(output.join(format!("{program}.json")), &bytes)
            .expect("bundled IDL must be staged for compilation");
    }

    // Squads is a third-party program at one address on every cluster. Its IDL
    // is checked in with the program clients rather than built from source.
    let squads = manifest_dir.join("../../packages/program-clients/idls/squads_multisig.json");
    println!("cargo:rerun-if-changed={}", squads.display());
    let bytes = fs::read(&squads)
        .unwrap_or_else(|error| panic!("Could not read {}: {error}", squads.display()));
    let idl: serde_json::Value =
        serde_json::from_slice(&bytes).expect("bundled Squads IDL must be valid JSON");
    assert_eq!(
        idl["metadata"]["name"].as_str(),
        Some("squads_multisig_program"),
        "unexpected Squads IDL"
    );
    fs::write(output.join("squads_multisig.json"), &bytes)
        .expect("bundled Squads IDL must be staged for compilation");

    for (variable, default) in [
        ("TRANSACTION_PARSER_DEPLOYMENT_NAME", "Local"),
        ("TRANSACTION_PARSER_NETWORK", "mainnet"),
    ] {
        println!("cargo:rerun-if-env-changed={variable}");
        let value = env::var(variable).unwrap_or_else(|_| default.to_owned());
        assert!(
            !value.trim().is_empty() && !value.chars().any(char::is_control),
            "invalid {variable}"
        );
        if variable == "TRANSACTION_PARSER_NETWORK" {
            assert!(
                matches!(value.as_str(), "devnet" | "testnet" | "mainnet"),
                "invalid build network"
            );
        }
        println!("cargo:rustc-env={variable}={value}");
    }

    println!("cargo:rerun-if-env-changed=BUILD_VERSION");
    println!("cargo:rerun-if-env-changed=GIT_COMMIT");
    if let Some(head) = git_path("HEAD") {
        println!("cargo:rerun-if-changed={head}");
    }
    if let Some(reference) =
        git_output(&["symbolic-ref", "-q", "HEAD"]).and_then(|name| git_path(&name))
    {
        println!("cargo:rerun-if-changed={reference}");
    }
    if let Some(packed_refs) = git_path("packed-refs") {
        println!("cargo:rerun-if-changed={packed_refs}");
    }

    let version =
        std::env::var("BUILD_VERSION").unwrap_or_else(|_| env!("CARGO_PKG_VERSION").to_owned());
    let commit = std::env::var("GIT_COMMIT")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(git_commit)
        .unwrap_or_else(|| "unknown".to_owned());

    println!("cargo:rustc-env=BUILD_VERSION={version}");
    println!("cargo:rustc-env=GIT_COMMIT={commit}");
}

fn git_path(name: &str) -> Option<String> {
    git_output(&["rev-parse", "--path-format=absolute", "--git-path", name])
}

fn git_commit() -> Option<String> {
    git_output(&["rev-parse", "--short=12", "HEAD"])
}

fn git_output(args: &[&str]) -> Option<String> {
    let output = Command::new("git").args(args).output().ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
        .filter(|value| !value.is_empty())
}
