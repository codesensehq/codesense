// SPDX-License-Identifier: MIT
//! `gifSearch`, the Inbox pane's GIF search: the `gif_search` tool's candidates, each with its
//! still as a `data:` URI the pane can show under its `img-src 'self' data:` CSP. The stills are
//! fetched for the person's own search, so only the team's remote media Off stops them.
//! `gifPicked` registers the person's pick with the provider, and `gifProvider` names the
//! provider a search would use, so the picker asks consent for that one.
use super::{search_paged, Candidate, GifError, GifService, Provider, SearchArgs};
use crate::media::{preview, Config, Remote};
use serde::Serialize;
use std::time::Duration;

/// A candidate with its still, when it arrived in time.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PageCandidate {
    #[serde(flatten)]
    pub candidate: Candidate,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_data: Option<String>,
}

/// The `gifSearch` result: `{status:"ok", provider, candidates, next}` with `previewData` on each
/// candidate whose still loaded within `deadline`, and `next` the `cursor` that asks for the
/// following page of a `query` search (`null`: there is none), or `{status:"error", error, message}`. With
/// the team's remote media Off it is `mediaOff`, before any keychain read or network call.
pub(crate) async fn search_page(
    service: &GifService,
    config: &Config,
    args: SearchArgs<'_>,
    stills: &dyn preview::PreviewFetch,
    deadline: Duration,
) -> serde_json::Value {
    if config.remote == Remote::Off {
        return GifError::MediaOff.tool_result();
    }
    let (provider, candidates, next) = match search_paged(service, Some(config), args).await {
        Ok(found) => found,
        Err(failed) => return failed.tool_result(),
    };
    let urls: Vec<&str> = candidates.iter().map(|c| c.preview_url.as_str()).collect();
    let data = preview::previews(stills, provider.hosts(), &urls, deadline).await;
    let candidates: Vec<PageCandidate> = candidates
        .into_iter()
        .zip(data)
        .map(|(candidate, preview_data)| PageCandidate {
            candidate,
            preview_data,
        })
        .collect();
    serde_json::json!({
        "status": "ok",
        "provider": provider,
        "candidates": candidates,
        "next": next,
    })
}

/// The `gifProvider` result from `dir`'s `gif.json` and the team `config` alone, with no keychain
/// read, network call or bucket token: `{status:"ok", provider}`, or `mediaOff` when the team's
/// remote media is off and `noProvider` when GIF search is off. A missing key is the search's to
/// report, since only a keychain read can tell. Blocking: it reads one small file.
pub(crate) fn provider_page(dir: &std::path::Path, config: &Config) -> serde_json::Value {
    if config.remote == Remote::Off {
        return GifError::MediaOff.tool_result();
    }
    let settings = super::settings::load(dir);
    if !settings.enabled {
        return GifError::NoProvider.tool_result();
    }
    serde_json::json!({"status": "ok", "provider": settings.provider})
}

/// The app's still client, made on first use.
fn stills() -> Result<std::sync::Arc<preview::Http>, String> {
    static STILLS: std::sync::OnceLock<std::sync::Arc<preview::Http>> = std::sync::OnceLock::new();
    if let Some(http) = STILLS.get() {
        return Ok(http.clone());
    }
    let http = std::sync::Arc::new(preview::Http::new()?);
    Ok(STILLS.get_or_init(|| http).clone())
}

/// `gifProvider` from the Inbox pane: the provider `gifSearch` would search for `team` now. The
/// dispatcher admits it from the pane only.
#[tauri::command]
pub async fn gif_provider_page(
    app: tauri::AppHandle,
    team: crate::commands::agent_inbox::InboxTeam,
) -> Result<serde_json::Value, String> {
    let team = crate::commands::dashboard_launch::LaunchTeam::from(team);
    let config = crate::media::config(&app, &team).await?;
    let dir = super::settings::data_dir(&app)?;
    tokio::task::spawn_blocking(move || provider_page(&dir, &config))
        .await
        .map_err(|e| e.to_string())
}

/// `gifSearch` from the Inbox pane: exactly one of `query` and `ids`, as `gif_search` takes
/// them, at the Settings rating ceiling. With `provider`, a search is refused before the key
/// read when that isn't the active provider. With `cursor`, a `query` search returns the page
/// that starts there: the `next` an earlier result gave. The dispatcher admits it from the pane only.
#[tauri::command]
pub async fn gif_search_page(
    app: tauri::AppHandle,
    team: crate::commands::agent_inbox::InboxTeam,
    query: Option<String>,
    ids: Option<Vec<String>>,
    limit: Option<i64>,
    provider: Option<String>,
    cursor: Option<u32>,
) -> Result<serde_json::Value, String> {
    let team = crate::commands::dashboard_launch::LaunchTeam::from(team);
    let config = crate::media::config(&app, &team).await?;
    let service = match super::service(&app) {
        Ok(service) => service,
        Err(e) => {
            log::warn!(target: "gif", "gif search page: unavailable: {e}");
            return Ok(GifError::ProviderUnavailable.tool_result());
        }
    };
    let stills = stills()?;
    let args = SearchArgs {
        query: query.as_deref(),
        ids: ids.as_deref(),
        limit,
        provider: provider.as_deref(),
        cursor,
        ..Default::default()
    };
    Ok(search_page(&service, &config, args, stills.as_ref(), preview::DEADLINE).await)
}

/// Check a pick of GIF `id` from `provider` and hand it to `register`. Resolves `{status:"ok"}`,
/// or `badQuery` for a provider or id that isn't one, with nothing registered.
pub(crate) fn picked(
    provider: &str,
    id: &str,
    register: impl FnOnce(Provider, String),
) -> serde_json::Value {
    let (Some(provider), true) = (Provider::parse(provider), super::valid_id(id)) else {
        return GifError::BadQuery("unknown GIF").tool_result();
    };
    register(provider, id.to_string());
    serde_json::json!({"status": "ok"})
}

/// `gifPicked` from the Inbox pane: the person picked a GIF in the picker. Its onclick goes
/// out in the background, once per pick; an id no search returned in the last hour, search Off
/// or no key is a quiet no-op. The dispatcher admits it from the pane only.
#[tauri::command]
pub async fn gif_picked(
    app: tauri::AppHandle,
    provider: String,
    id: String,
) -> Result<serde_json::Value, String> {
    Ok(picked(
        &provider,
        &id,
        |provider, id| match super::register::registration(&app) {
            Ok(registration) => super::register::click_in_background(&registration, provider, id),
            Err(e) => log::warn!(target: "gif", "gif pick: registration unavailable: {e}"),
        },
    ))
}
