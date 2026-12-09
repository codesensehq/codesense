// SPDX-License-Identifier: MIT
//! Apps: packages in content (`apps/<id>/app.yaml`, a connector definition and tiles) that the
//! engine runs the same way, with no per-app native code. `design/SV-APPS/app-spec.md` is the
//! spec.
//!
//! This module finds packages and reads their manifests ([`discover`]), and gives the records
//! loader the collections each valid package declares ([`app_collections`]). A package that
//! fails validation declares nothing; `app_validate` says why.
pub(crate) mod manifest;
#[cfg(test)]
mod tests;

use std::path::Path;

use crate::context_repo::caller_scope::CallerScope;
use crate::records::schema::{guarded_path, Collection, Scope};
pub(crate) use manifest::{Finding, Manifest};

/// Where packages live under a scope root.
pub(crate) const APPS_DIR: &str = "content/apps";

/// One package found in a content root.
#[derive(Debug, Clone)]
pub(crate) struct Package {
    /// The package folder's name.
    pub(crate) folder: String,
    /// The manifest when it parsed and passed every rule; the findings otherwise.
    pub(crate) manifest: Result<Manifest, Vec<Finding>>,
}

impl Package {
    /// The path a person reads the manifest at, for messages: `apps/<folder>/app.yaml`.
    pub(crate) fn declarer(&self) -> String {
        format!("apps/{}/app.yaml", self.folder)
    }
}

/// Reads one package folder: its manifest, parsed and validated for `scope`.
pub(crate) fn read_package(dir: &Path, scope: Scope) -> Package {
    let folder = dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_string();
    let manifest = std::fs::read_to_string(dir.join("app.yaml"))
        .map_err(|e| {
            vec![Finding {
                path: "app.yaml".into(),
                reason: format!("could not be read: {}", e.kind()),
            }]
        })
        .and_then(|text| Manifest::parse(&text))
        .and_then(|manifest| match manifest.validate(&folder, scope) {
            findings if findings.is_empty() => Ok(manifest),
            findings => Err(findings),
        });
    Package { folder, manifest }
}

/// The packages under `root` that `caller` may see, sorted by folder. A folder without an
/// `app.yaml` is not a package. Read each time, like schema files, so an edit applies at once.
pub(crate) fn discover(
    root: &Path,
    scope: Scope,
    caller: &CallerScope,
) -> Result<Vec<Package>, String> {
    let apps = guarded_path(root, Path::new(APPS_DIR))?;
    if !caller.visible(&apps) || !apps.is_dir() {
        return Ok(vec![]);
    }
    let mut dirs = std::fs::read_dir(&apps)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| caller.allows(p))
        .filter(|p| {
            std::fs::symlink_metadata(p).is_ok_and(|m| m.is_dir())
                && std::fs::symlink_metadata(p.join("app.yaml")).is_ok_and(|m| m.is_file())
        })
        .collect::<Vec<_>>();
    dirs.sort();
    Ok(dirs.iter().map(|d| read_package(d, scope)).collect())
}

/// The collections every valid package under `root` declares, each with the package that
/// declared it. A package that cannot be read or fails validation declares nothing.
pub(crate) fn app_collections(
    root: &Path,
    scope: Scope,
    caller: &CallerScope,
) -> Vec<(String, Collection)> {
    let packages = match discover(root, scope, caller) {
        Ok(packages) => packages,
        Err(error) => {
            log::warn!(target: "apps", "apps folder unreadable: {error}");
            return vec![];
        }
    };
    packages
        .iter()
        .filter_map(|p| match &p.manifest {
            Ok(manifest) => Some((p.declarer(), manifest.collections(scope))),
            Err(findings) => {
                log::warn!(
                    target: "apps",
                    "{} is not served: {} finding(s); see app_validate",
                    p.declarer(),
                    findings.len()
                );
                None
            }
        })
        .flat_map(|(declarer, collections)| {
            collections.into_iter().map(move |c| (declarer.clone(), c))
        })
        .collect()
}
