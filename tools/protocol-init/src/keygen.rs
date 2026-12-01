//! Generate the deployment's keys inside K8s and publish their
//! addresses.
//!
//! Nothing here touches the chain. It runs before the protocol config is
//! bootstrapped because the pipeline needs the init authority's address to
//! record in it.

use std::collections::BTreeMap;

use crate::cluster::Cluster;
use crate::error::{Error, Result};
use crate::keys::{self, Provisioned, Role};

pub struct Args {
    pub namespace: String,
    pub addresses_config_map: String,
}

pub fn run(args: &Args) -> Result<()> {
    let cluster = Cluster::connect(&args.namespace)?;
    let published = cluster
        .read_config_map(&args.addresses_config_map)?
        .unwrap_or_default();

    let mut addresses = BTreeMap::new();
    let mut unrecoverable = Vec::new();
    for role in Role::PERSISTENT {
        let key = role.address_key();
        let address = match keys::provision(&cluster, role)? {
            Provisioned::Created(address) => {
                println!("created secret {:32} {address}", role.secret());
                address.to_string()
            }
            // The key survives from an earlier run, and this phase cannot read
            // it back — its address comes only from what that run published, so
            // a missing entry leaves the Secret for an operator to delete.
            Provisioned::Kept => match published.get(&key) {
                Some(address) => address.clone(),
                // Collected rather than returned, so one run names every Secret
                // that has to be dealt with. Failing at the first would have an
                // operator clear them one deploy at a time.
                None => {
                    unrecoverable.push(role.secret());
                    continue;
                }
            },
        };
        println!("  {key:26} {address}");
        addresses.insert(key, address);
    }

    if !unrecoverable.is_empty() {
        return Err(Error::precondition(format!(
            "{} secret(s) already exist here, and configmap {} has no address for them, so this phase can \
             neither read them nor recover what they hold: {}.\n\
             Delete them and re-run, which mints fresh keys:\n    \
             kubectl -n {} delete secret {}",
            unrecoverable.len(),
            args.addresses_config_map,
            unrecoverable.join(", "),
            cluster.namespace(),
            unrecoverable.join(" "),
        )));
    }

    cluster.write_config_map(&args.addresses_config_map, addresses)?;
    println!(
        "published addresses to configmap {} in {}",
        args.addresses_config_map,
        cluster.namespace()
    );
    Ok(())
}
