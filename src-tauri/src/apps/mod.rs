// SPDX-License-Identifier: MIT
//! Apps: packages in content (`apps/<id>/app.yaml`, a connector definition and tiles) that the
//! engine runs the same way, with no per-app native code. `design/SV-APPS/app-spec.md` is the
//! spec.
//!
//! This module finds packages and reads their manifests ([`discover`]), gives the records
//! loader the collections each valid package declares ([`app_collections`]), and runs each
//! enabled app's connector headless ([`runner`], started by [`spawn`]). A package that fails
//! validation declares nothing and never runs; `app_validate` says why. A package's tiles read
//! live through [`view`], which keeps what they show for agents and writes [`file_cache`].
pub(crate) mod actions;
pub(crate) mod browser_drive;
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
pub(crate) mod browser_pointer;
#[cfg(test)]
mod browser_drive_tests;
pub(crate) mod describe;
#[cfg(test)]
mod describe_tests;
pub(crate) mod drive;
#[cfg(test)]
mod drive_tests;
pub(crate) mod file_cache;
pub(crate) mod manifest;
pub(crate) mod present;
pub(crate) mod runner;
pub(crate) mod settings;
pub(crate) mod tile_key;
#[cfg(test)]
mod runner_tests;
#[cfg(test)]
mod tests;
pub(crate) mod upstream;
pub(crate) mod verbs;
#[cfg(test)]
mod verbs_tests;
pub(crate) mod view;
#[cfg(test)]
mod view_tests;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};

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
    pub(crate) dir: PathBuf,
    /// The manifest when it parsed and passed every rule; the findings otherwise.
    pub(crate) manifest: Result<Manifest, Vec<Finding>>,
    /// Problems that do not stop a valid package from loading.
    pub(crate) warnings: Vec<Finding>,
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
    let mut warnings = vec![];
    let manifest = std::fs::read_to_string(dir.join("app.yaml"))
        .map_err(|e| {
            vec![Finding {
                path: "app.yaml".into(),
                reason: format!("could not be read: {}", std::io::Error::kind(&e)),
                warning: false,
            }]
        })
        .and_then(|text| Manifest::parse(&text))
        .and_then(|manifest| {
            let findings = manifest.validate(&folder, scope);
            if Iterator::all(&mut findings.iter(), |f| f.warning) {
                warnings = findings;
                Ok(manifest)
            } else {
                Err(findings)
            }
        });
    Package {
        folder,
        dir: dir.to_path_buf(),
        manifest,
        warnings,
    }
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
        .filter_map(|e| Result::ok(e).map(|e| std::fs::DirEntry::path(&e)))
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
            Ok(manifest) => Some((p.declarer(), Manifest::collections(manifest, scope))),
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

use crate::records::binding::Binding;

/// Every package `binding` can see: Private first, then the team's.
pub(crate) fn packages(binding: &Binding) -> Vec<(Scope, Package)> {
    let roots = std::iter::once((binding.private_root.as_path(), Scope::Private)).chain(
        binding
            .team_root
            .iter()
            .map(|root| (root.as_path(), Scope::Team)),
    );
    roots
        .flat_map(|(root, scope)| {
            discover(root, scope, &binding.caller)
                .unwrap_or_default()
                .into_iter()
                .map(move |p| (scope, p))
        })
        .collect()
}

fn scope_name(scope: Scope) -> &'static str {
    if scope == Scope::Private {
        "private"
    } else {
        "team"
    }
}

/// `app_list`: each package with its scope, whether it is valid and enabled, and its last
/// status.
pub(crate) fn list(binding: &Binding) -> Value {
    let apps: Vec<Value> = packages(binding)
        .into_iter()
        .map(|(scope, package)| {
            let mut row = json!({
                "app": package.folder,
                "scope": scope_name(scope),
                "path": package.declarer(),
            });
            match &package.manifest {
                Ok(manifest) => {
                    let sync = Result::ok(binding.resolve(&manifest.sync_collection()));
                    let read = |id: &str| sync.as_ref().and_then(|s| Result::ok(s.read(id)));
                    let settings = read("settings");
                    let status = read("status");
                    row["valid"] = json!(true);
                    row["enabled"] = json!(settings.is_some_and(|r| runner::is_on(&r.fields)));
                    if let Some(status) = status {
                        for key in ["state", "message", "lastSyncAt", "rowsWritten"] {
                            if let Some(value) = status.fields.get(key) {
                                row[key] = value.clone();
                            }
                        }
                    }
                }
                Err(findings) => {
                    row["valid"] = json!(false);
                    row["enabled"] = json!(false);
                    row["findings"] = json!(findings.len());
                }
            }
            row
        })
        .collect();
    json!({ "apps": apps })
}

/// `app_validate`: the findings for the package in folder `app`, Private first.
pub(crate) fn validate(binding: &Binding, app: &str) -> Result<Value, String> {
    let (scope, package) =
        Iterator::find(&mut packages(binding).into_iter(), |(_, p)| p.folder == app)
            .ok_or_else(|| format!("no app package apps/{app}/ in your Private or team content"))?;
    let path = package.declarer();
    let findings = match package.manifest {
        Ok(_) => package.warnings,
        Err(findings) => findings,
    };
    Ok(json!({
        "app": app,
        "scope": scope_name(scope),
        "path": path,
        "valid": Iterator::all(&mut findings.iter(), |f| f.warning),
        "findings": findings,
    }))
}

/// The app's runner targets for the context open in the app: every valid package, Private and
/// the active team's, bound to that team's records.
fn targets(binding: &Binding) -> Vec<runner::Target> {
    packages(binding)
        .into_iter()
        .filter(|(_, p)| p.manifest.is_ok())
        .map(|(_, package)| runner::Target {
            package,
            binding: binding.clone(),
        })
        .collect()
}

/// The engine's connectors in the app: the active team's hub as upstream. No connector form
/// ships yet, so every app reports `needs-setup` until the sync plan lands.
struct AppEnv {
    hub: Arc<crate::mcp::hub::Hub>,
}

impl runner::Env for AppEnv {
    fn upstream(&self, target: &runner::Target) -> Arc<dyn upstream::Upstream> {
        let manifest = target
            .package
            .manifest
            .as_ref()
            .expect("targets are valid packages");
        Arc::new(upstream::HubUpstream::for_app(self.hub.clone(), manifest))
    }
    fn connector(&self, _: &runner::Target) -> Result<Arc<dyn upstream::Connector>, String> {
        Err(
            "this CodeSense cannot run the app's connector yet; declarative sync plans come \
             in a later release"
                .into(),
        )
    }
}

/// Starts the runner for the app: every [`runner::TICK`] it runs the due apps of the context
/// open in the app. A tick with no context, no active team or no hub does nothing.
pub(crate) fn spawn<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        let runner = runner::Runner::default();
        let mut ticks = tokio::time::interval(runner::TICK);
        // The first tick is immediate; skip it so the hub and the context are up first.
        ticks.tick().await;
        loop {
            ticks.tick().await;
            let Ok(ctx) = crate::commands::route_to_context::derive_active_context(&app).await
            else {
                continue;
            };
            let Ok(hub) = crate::mcp::hub::tools::active_hub(ctx.clone()).await else {
                continue;
            };
            let (home, principal, org, team) = (
                ctx.codesense_home.clone(),
                crate::commands::route_to_context::ActiveContext::principal(&ctx),
                ctx.org_slug.clone(),
                ctx.team_name.clone(),
            );
            let found = crate::commands::await_blocking("apps.targets", move || {
                Binding::from_context(&home, &principal, &org, team.as_deref())
                    .map(|binding| targets(&binding))
            })
            .await;
            match found {
                Ok(targets) if !Vec::is_empty(&targets) => {
                    runner.tick(targets, Arc::new(AppEnv { hub }));
                }
                Ok(_) => {}
                Err(error) => log::warn!(target: "apps", "apps not read: {error}"),
            }
        }
    });
}
