//! Kubernetes access, over `kubectl`.
//!
//! Everything the phases need is create, read, patch and delete on Secrets and
//! ConfigMaps in one namespace, which `kubectl` covers with a manifest on stdin
//! — the same shape the deploy scripts already use. Key material therefore never
//! reaches a command line.
//!
//! Inside a Job, `kubectl` authenticates as the pod's ServiceAccount without any
//! configuration; outside one, it uses the current kubeconfig context.

use std::collections::BTreeMap;
use std::io::Write;
use std::process::{Command, Stdio};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde_json::{json, Value};

use crate::error::{Error, Result};

pub struct Cluster {
    namespace: String,
}

impl Cluster {
    pub fn connect(namespace: &str) -> Result<Self> {
        let cluster = Cluster {
            namespace: namespace.to_owned(),
        };
        // Fail here rather than on the first write, so a missing binary or an
        // unreachable API server is reported before anything is created.
        cluster.run(&["version", "--output=json"], None)?;
        Ok(cluster)
    }

    pub fn namespace(&self) -> &str {
        &self.namespace
    }

    /// Create a one-entry Secret, reporting whether it was this call that
    /// created it. An existing Secret is left exactly as it is: the phase that
    /// generates keys has no permission to overwrite one, and silently rotating
    /// a key a service is already mounting would break that service.
    pub fn create_secret(&self, name: &str, entry: &str, contents: Vec<u8>) -> Result<bool> {
        let manifest = json!({
            "apiVersion": "v1",
            "kind": "Secret",
            "metadata": { "name": name },
            "data": { entry: BASE64.encode(contents) },
        });
        self.create(&manifest)
    }

    pub fn read_secret(&self, name: &str, entry: &str) -> Result<Vec<u8>> {
        let secret = self.read("secret", name)?.ok_or_else(|| {
            Error::precondition(format!(
                "secret {name} is missing from namespace {}",
                self.namespace
            ))
        })?;
        let encoded = secret
            .get("data")
            .and_then(|data| data.get(entry))
            .and_then(Value::as_str)
            .ok_or_else(|| Error::precondition(format!("secret {name} has no `{entry}` entry")))?;
        BASE64
            .decode(encoded)
            .map_err(|e| Error::precondition(format!("secret {name}/{entry} is not base64: {e}")))
    }

    /// Delete the Secret, treating an absent one as done.
    pub fn delete_secret(&self, name: &str) -> Result<()> {
        self.run(&["delete", "secret", name, "--ignore-not-found"], None)?;
        Ok(())
    }

    pub fn read_config_map(&self, name: &str) -> Result<Option<BTreeMap<String, String>>> {
        let Some(config_map) = self.read("configmap", name)? else {
            return Ok(None);
        };
        let entries = match config_map.get("data") {
            Some(Value::Object(data)) => data
                .iter()
                .map(|(key, value)| {
                    let value = value.as_str().ok_or_else(|| {
                        Error::precondition(format!("configmap {name}/{key} is not a string"))
                    })?;
                    Ok((key.clone(), value.to_owned()))
                })
                .collect::<Result<BTreeMap<String, String>>>()?,
            // A ConfigMap with no entries at all reports `data` absent.
            _ => BTreeMap::new(),
        };
        Ok(Some(entries))
    }

    pub fn require_config_map(&self, name: &str) -> Result<BTreeMap<String, String>> {
        self.read_config_map(name)?.ok_or_else(|| {
            Error::precondition(format!(
                "configmap {name} is missing from namespace {}",
                self.namespace
            ))
        })
    }

    /// Publish `data`, creating the ConfigMap or merging into an existing one.
    /// Entries already there under other keys survive, so two runs that discover
    /// different things both leave their findings behind.
    pub fn write_config_map(&self, name: &str, data: BTreeMap<String, String>) -> Result<()> {
        let manifest = json!({
            "apiVersion": "v1",
            "kind": "ConfigMap",
            "metadata": { "name": name },
            "data": data,
        });
        if self.create(&manifest)? {
            return Ok(());
        }
        let patch = json!({ "data": data }).to_string();
        self.run(
            &[
                "patch",
                "configmap",
                name,
                "--type=merge",
                "--patch-file=/dev/stdin",
            ],
            Some(patch.as_bytes()),
        )?;
        Ok(())
    }

    /// `true` when this call created the object, `false` when one of that name
    /// was already there. Every other failure is an error.
    fn create(&self, manifest: &Value) -> Result<bool> {
        match self.run(
            &["create", "--filename=-"],
            Some(manifest.to_string().as_bytes()),
        ) {
            Ok(_) => Ok(true),
            // The reason token the API server returns, which `kubectl` prints
            // verbatim: `Error from server (AlreadyExists): ...`.
            Err(Error::Cluster(message)) if message.contains("AlreadyExists") => Ok(false),
            Err(e) => Err(e),
        }
    }

    fn read(&self, kind: &str, name: &str) -> Result<Option<Value>> {
        let output = self.run(
            &["get", kind, name, "--ignore-not-found", "--output=json"],
            None,
        )?;
        if output.trim().is_empty() {
            return Ok(None);
        }
        serde_json::from_str(&output)
            .map(Some)
            .map_err(|e| Error::cluster(format!("parse {kind} {name}"), e))
    }

    /// Run `kubectl` against this namespace and hand back its stdout. Manifests
    /// and patches arrive on stdin rather than in arguments, so nothing sensitive
    /// is visible in the process list.
    fn run(&self, args: &[&str], stdin: Option<&[u8]>) -> Result<String> {
        let mut command = Command::new("kubectl");
        command
            .arg("--namespace")
            .arg(&self.namespace)
            .args(args)
            .stdin(if stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command
            .spawn()
            .map_err(|e| Error::cluster("run kubectl (is it on PATH?)", e))?;
        if let Some(bytes) = stdin {
            child
                .stdin
                .take()
                .expect("stdin was piped")
                .write_all(bytes)
                .map_err(|e| Error::cluster("write to kubectl", e))?;
        }
        let output = child
            .wait_with_output()
            .map_err(|e| Error::cluster("wait for kubectl", e))?;
        if !output.status.success() {
            return Err(Error::Cluster(format!(
                "kubectl {}: {}",
                args.join(" "),
                String::from_utf8_lossy(&output.stderr).trim()
            )));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }
}
