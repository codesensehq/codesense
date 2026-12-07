// SPDX-License-Identifier: MIT
use super::{await_blocking, route_to_context};
use crate::queue_roles::RoleConfig;
use tauri::{AppHandle, Emitter};

pub(crate) const ROLES_CHANGED: &str = "roles:changed";

pub(crate) fn content(
    resolution: &route_to_context::ContextResolution,
) -> Result<std::path::PathBuf, String> {
    let ctx = match resolution {
        route_to_context::ContextResolution::Ok(ctx) => ctx,
        _ => return Err("team content is not available on this machine".into()),
    };
    crate::agents::roots::team_content_dir(
        &ctx.codesense_home,
        &route_to_context::ActiveContext::principal(&ctx),
        &ctx.org_slug,
        ctx.team_name.as_deref().ok_or("no team selected")?,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn roles_list(app: AppHandle, team_key: String) -> Result<Vec<RoleConfig>, String> {
    roles_list_for(app, team_key, Default::default()).await
}

pub(crate) async fn roles_list_for<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    team_key: String,
    scope: crate::context_repo::caller_scope::CallerScope,
) -> Result<Vec<RoleConfig>, String> {
    let (org, team) = team_key.split_once(':').ok_or("expected org:team")?;
    let ctx = route_to_context::derive_context_for(&app, org, team).await?;
    await_blocking("roles_list", move || {
        crate::queue_roles::list_for_cached(&content(&ctx)?, &scope)
    })
    .await
}

#[tauri::command]
pub async fn role_save(
    app: AppHandle,
    team_key: String,
    config: RoleConfig,
) -> Result<RoleConfig, String> {
    let (org, team) = team_key.split_once(':').ok_or("expected org:team")?;
    // A note write is refused in plain words while the role's swap runs.
    if config.note.is_some() {
        let id = crate::queue_roles::normalize_role(&config.id)?;
        super::role_handoff::check_note_writable(&app, org, team, &id).await?;
    }
    let ctx = route_to_context::derive_context_uncached(&app, org, team).await?;
    let result = await_blocking("role_save", move || {
        crate::queue_roles::save(&content(&ctx)?, config)
    })
    .await?;
    let _ = app.emit(ROLES_CHANGED, ());
    super::agent_read_model::agent_state_changed(&app);
    Ok(result)
}

/// The record of role `id` in `org`'s `team`, if there is one.
pub(crate) async fn role_get_for(
    app: &AppHandle,
    org: &str,
    team: &str,
    id: &str,
) -> Result<Option<RoleConfig>, String> {
    let ctx = route_to_context::derive_context_uncached(app, org, team).await?;
    let id = id.to_string();
    await_blocking("role_get", move || {
        crate::queue_roles::get(&content(&ctx)?, &id)
    })
    .await
}

/// Make the record of role `id`, or return the one that exists. Idempotent.
pub(crate) async fn role_create_for(
    app: &AppHandle,
    org: &str,
    team: &str,
    id: &str,
    request: crate::queue_roles::RoleCreate,
) -> Result<(RoleConfig, bool), String> {
    let ctx = route_to_context::derive_context_uncached(app, org, team).await?;
    let id = id.to_string();
    let (config, created) = await_blocking("role_create", move || {
        crate::queue_roles::create(&content(&ctx)?, &id, request)
    })
    .await?;
    if created {
        let _ = app.emit(ROLES_CHANGED, ());
        super::agent_read_model::agent_state_changed(app);
    }
    Ok((config, created))
}
