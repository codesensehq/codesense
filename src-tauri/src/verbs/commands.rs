// SPDX-License-Identifier: MIT
use super::*;
use std::sync::{Mutex, OnceLock};
use tauri::State;
#[derive(Default)]
pub struct VerbState(pub Mutex<Dispatcher>);
fn now() -> u64 {
    static START: OnceLock<std::time::Instant> = OnceLock::new();
    START
        .get_or_init(std::time::Instant::now)
        .elapsed()
        .as_millis() as u64
}
pub(crate) async fn read_policy<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    principal: &str,
) -> Result<Policy, String> {
    let path = crate::commands::system::app_state_file(&app)?;
    read_policy_at(app, path, principal).await
}
async fn read_policy_at<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    path: std::path::PathBuf,
    principal: &str,
) -> Result<Policy, String> {
    let policy = crate::commands::system::dashboard_policy(app, path, principal.into()).await?;
    serde_json::from_value(policy).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn verb_dispatch(
    app: tauri::AppHandle,
    state: State<'_, VerbState>,
    caller: Caller,
    expected_principal: String,
    verb: String,
    args: serde_json::Value,
    flushing: Option<bool>,
) -> Result<Decision, String> {
    // A frame's actor can be a stored message sender. Policy belongs to the
    // renderer's immutable local profile; the published profile fences changes.
    let policy = read_policy(app.clone(), &expected_principal).await?;
    use tauri::Manager;
    let frame = app
        .state::<std::sync::Arc<crate::dashboard_stream::frame::FrameStore>>()
        .by_id(&caller.frame_id);
    let mut dispatcher = state.0.lock().map_err(|e| e.to_string())?;
    dispatcher.set_flushing(&caller.frame_id, flushing.unwrap_or(false));
    let held = HeldCall::of(&app, frame.as_ref(), &verb, &args);
    let decision =
        dispatch_registered_frame(&mut dispatcher, frame.as_ref(), &verb, args, &policy, now());
    dispatcher.set_flushing(&caller.frame_id, false);
    drop(dispatcher);
    // An app verb held for the person while an agent drives the page: the agent waits on the
    // person, so the person's needs-you and briefing show it as that agent's question.
    if let (Decision::Pending { confirm_id, .. }, Some(held)) = (&decision, held) {
        held.open(&app, confirm_id);
    }
    Ok(decision)
}

/// An `app.call` on a frame an agent is driving: what its held verb's ask says.
struct HeldCall {
    session: String,
    agent: String,
    app: String,
    verb: String,
    arg_names: Vec<String>,
    why: Option<String>,
    tile: String,
}

impl HeldCall {
    fn of<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        frame: Option<&crate::dashboard_stream::frame::FrameRecord>,
        verb: &str,
        args: &serde_json::Value,
    ) -> Option<Self> {
        use tauri::Manager;
        if verb != "app.call" {
            return None;
        }
        let frame = frame?;
        let driver = app
            .try_state::<std::sync::Arc<crate::apps::drive::Driving>>()?
            .driver_of(&frame.frame_id, now())?;
        let tile = Result::ok(crate::apps::view::app_tile(frame))?;
        Some(Self {
            session: driver.session,
            agent: driver.agent,
            app: tile.manifest.display_title(),
            verb: serde_json::Value::as_str(&args["verb"])
                .unwrap_or_default()
                .to_string(),
            arg_names: crate::apps::held_ask::arg_names(args),
            why: serde_json::Value::as_str(&args["why"]).map(str::to_string),
            tile: frame.frame_id.clone(),
        })
    }

    fn open<R: tauri::Runtime>(&self, app: &tauri::AppHandle<R>, confirm_id: &str) {
        let held = crate::apps::held_ask::HeldVerb {
            agent: &self.agent,
            app: &self.app,
            verb: &self.verb,
            arg_names: &self.arg_names,
            why: self.why.as_deref(),
            tile: &self.tile,
        };
        crate::apps::held_ask::open(app, confirm_id, &self.session, &held);
    }
}

fn dispatch_registered_frame(
    dispatcher: &mut Dispatcher,
    frame: Option<&crate::dashboard_stream::frame::FrameRecord>,
    verb: &str,
    args: serde_json::Value,
    policy: &Policy,
    at: u64,
) -> Decision {
    match frame {
        Some(frame) => dispatcher.dispatch_frame(frame, verb, args, policy, at),
        None => Decision::Deny {
            reason: "denied: frame released".into(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dashboard_stream::frame::{FrameGrant, FramePolicy, FrameStore};
    use serde_json::json;

    fn saving_app(
        home: &std::path::Path,
    ) -> (tauri::App<tauri::test::MockRuntime>, std::path::PathBuf) {
        let app = crate::commands::system::profile_test_app(home);
        let path = home.join("app-data").join("app-state.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        (app, path)
    }

    fn save(
        app: &tauri::App<tauri::test::MockRuntime>,
        path: &std::path::Path,
        state: serde_json::Value,
    ) {
        crate::commands::system::write_app_state(
            app.handle(),
            path,
            Some("41"),
            &state.to_string(),
            true,
        )
        .unwrap();
    }

    fn read(app: &tauri::App<tauri::test::MockRuntime>, path: &std::path::Path) -> Policy {
        tauri::async_runtime::block_on(read_policy_at(
            app.handle().clone(),
            path.to_path_buf(),
            "41",
        ))
        .unwrap()
    }

    #[test]
    fn a_stricter_policy_saved_through_app_state_denies_the_next_verb() {
        let home = tempfile::tempdir().unwrap();
        let (app, path) = saving_app(home.path());
        let stop_from_a_message = |policy: &Policy| {
            let caller = Caller {
                records_binding: None,
                kind: serde_json::from_value(json!("message")).unwrap(),
                frame_id: "frame".into(),
                principal: "41".into(),
                dashboard: "Board".into(),
                slot: "center".into(),
                team: None,
                scope: "message".into(),
            };
            Dispatcher::default().dispatch(caller, "stopSession", json!({}), policy, 0)
        };
        save(&app, &path, json!({"viewer": {}}));
        assert!(matches!(
            stop_from_a_message(&read(&app, &path)),
            Decision::Admit { .. }
        ));
        save(
            &app,
            &path,
            json!({"dashboardPolicy": {"preset": "team-safe"}}),
        );
        assert_eq!(
            stop_from_a_message(&read(&app, &path)),
            Decision::Deny {
                reason: "denied: message frame".into()
            }
        );
    }

    #[test]
    fn the_verb_policy_read_does_not_wait_for_profile_io() {
        use std::sync::mpsc;
        use std::time::Duration;
        use tauri::Manager;
        let home = tempfile::tempdir().unwrap();
        let (app, path) = saving_app(home.path());
        save(
            &app,
            &path,
            json!({"dashboardPolicy": {"preset": "team-safe"}}),
        );
        let (entered, held) = mpsc::channel();
        let (read_done, released) = mpsc::channel::<()>();
        let handle = app.handle().clone();
        let holder = std::thread::spawn(move || {
            handle
                .state::<crate::commands::local_profile::LocalProfileState>()
                .with_expected(Some("41"), || {
                    entered.send(()).unwrap();
                    Ok(released.recv_timeout(Duration::from_secs(2)).is_ok())
                })
        });
        held.recv_timeout(Duration::from_secs(5)).unwrap();
        let policy = read(&app, &path);
        let _ = read_done.send(());
        assert!(
            holder.join().unwrap().unwrap(),
            "the verb's policy read waited for the profile I/O lock"
        );
        assert!(policy.preset == Preset::TeamSafe);
    }
    #[test]
    fn releasing_a_frame_between_resolution_and_admission_never_grants_full_access() {
        let frames = FrameStore::default();
        let frame = frames.mint(
            9321,
            FrameGrant {
                frame_id: String::new(),
                principal: "human".into(),
                dashboard: "board".into(),
                slot: "right-pane".into(),
                team: None,
                scope: "private".into(),
            },
            "/ctx".into(),
            "/ctx/board.html".into(),
            "/ctx".into(),
            FramePolicy::default(),
            None,
        );
        let caller = Caller::from(&frame);
        frames.release(&frame.frame_id);
        assert_eq!(
            dispatch_registered_frame(
                &mut Dispatcher::default(),
                frames.by_id(&caller.frame_id).as_ref(),
                "sessions",
                serde_json::json!({}),
                &Policy::default(),
                0
            ),
            Decision::Deny {
                reason: "denied: frame released".into()
            }
        );
    }
}

#[tauri::command]
pub fn verb_answer(
    app: tauri::AppHandle,
    state: State<'_, VerbState>,
    confirm_id: String,
    allow: bool,
) -> Result<Call, String> {
    let call = state
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .answer(&confirm_id, allow);
    // Settled on the sheet: an agent's open question for it is handled.
    crate::apps::held_ask::settled_on_sheet(&app, &confirm_id);
    call
}
#[tauri::command]
pub fn verb_settle(
    state: State<'_, VerbState>,
    call_id: String,
    landed: bool,
    reason: String,
) -> Result<(), String> {
    Dispatcher::settle(
        &mut *state.0.lock().map_err(|e| e.to_string())?,
        &call_id,
        landed,
        &reason,
    )
}
