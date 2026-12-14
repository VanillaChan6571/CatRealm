use crate::AppState;
#[cfg(windows)]
use crate::game_activity_catalog::GameActivityCatalog;
use serde::Serialize;
use serde_json::{json, Value};
use std::fs::OpenOptions;
use std::io::{ErrorKind, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

const POLL_INTERVAL: Duration = Duration::from_secs(15);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GameActivity {
    activity_type: &'static str,
    activity_text: String,
    activity_started_at: Option<i64>,
    process_name: String,
    process_id: u32,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GameActivityStateValue {
    supported: bool,
    enabled: bool,
    status: &'static str,
    activity: Option<GameActivity>,
    last_error: Option<String>,
    updated_at: u128,
}

pub(crate) struct GameActivityService {
    enabled: AtomicBool,
    poller_running: AtomicBool,
    state: Mutex<GameActivityStateValue>,
    #[cfg(windows)]
    catalog: Mutex<GameActivityCatalog>,
}

impl GameActivityService {
    pub(crate) fn new() -> Self {
        let supported = cfg!(target_os = "windows");
        Self {
            enabled: AtomicBool::new(false),
            poller_running: AtomicBool::new(false),
            #[cfg(windows)]
            catalog: Mutex::new(GameActivityCatalog::default()),
            state: Mutex::new(GameActivityStateValue {
                supported,
                enabled: false,
                status: if supported { "disabled" } else { "unsupported" },
                activity: None,
                last_error: None,
                updated_at: crate::now_ms(),
            }),
        }
    }

    fn state_value(&self) -> Value {
        serde_json::to_value(self.state.lock().unwrap().clone()).unwrap_or_else(|_| {
            json!({
                "supported": false,
                "enabled": false,
                "status": "unsupported",
                "activity": null,
                "lastError": "serialization_failed",
                "updatedAt": crate::now_ms(),
            })
        })
    }

    fn set_state(&self, patch: GameActivityStatePatch) -> Value {
        let mut state = self.state.lock().unwrap();
        if patch.enabled == Some(true) && !self.enabled.load(Ordering::SeqCst) {
            return serde_json::to_value(&*state).unwrap_or(Value::Null);
        }
        if let Some(enabled) = patch.enabled {
            state.enabled = enabled;
        }
        if let Some(status) = patch.status {
            state.status = status;
        }
        if patch.activity_set {
            state.activity = patch.activity;
        }
        if patch.last_error_set {
            state.last_error = patch.last_error;
        }
        state.updated_at = crate::now_ms();
        serde_json::to_value(state.clone()).unwrap_or(Value::Null)
    }

    #[cfg(windows)]
    fn refresh_once(&self, invalidate_catalog: bool) -> Value {
        let mut catalog = self.catalog.lock().unwrap();
        if invalidate_catalog {
            catalog.invalidate();
        }
        if !self.enabled.load(Ordering::SeqCst) {
            return self.state_value();
        }

        catalog.refresh_if_due();
        if !self.enabled.load(Ordering::SeqCst) {
            return self.state_value();
        }

        match detect_windows_game_activity(&catalog) {
            Ok(activity) => self.set_state(GameActivityStatePatch {
                enabled: Some(true),
                status: Some(if activity.is_some() { "active" } else { "idle" }),
                activity_set: true,
                activity,
                last_error_set: true,
                last_error: None,
            }),
            Err(error) => self.set_state(GameActivityStatePatch {
                enabled: Some(true),
                status: Some("error"),
                activity_set: true,
                activity: None,
                last_error_set: true,
                last_error: Some(error),
            }),
        }
    }

    #[cfg(not(windows))]
    fn refresh_once(&self, _invalidate_catalog: bool) -> Value {
        self.state_value()
    }

    fn ensure_poller(&self, app: AppHandle) {
        if self
            .poller_running
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }

        thread::spawn(move || loop {
            thread::sleep(POLL_INTERVAL);
            let app_state = app.state::<AppState>();
            let service = &app_state.game_activity;
            if !service.enabled.load(Ordering::SeqCst) {
                service.poller_running.store(false, Ordering::SeqCst);
                if service.enabled.load(Ordering::SeqCst) {
                    service.ensure_poller(app.clone());
                }
                break;
            }
            let state = service.refresh_once(false);
            let _ = app.emit("game-activity-state", state);
        });
    }
}

#[derive(Default)]
struct GameActivityStatePatch {
    enabled: Option<bool>,
    status: Option<&'static str>,
    activity_set: bool,
    activity: Option<GameActivity>,
    last_error_set: bool,
    last_error: Option<String>,
}

#[tauri::command]
pub fn get_game_activity_state(state: State<AppState>) -> Value {
    state.game_activity.state_value()
}

#[tauri::command]
pub async fn save_game_process_json(app: AppHandle, games: Vec<Value>) -> Result<String, String> {
    let downloads = app.path().download_dir().map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let json = serde_json::to_vec_pretty(&games).map_err(|error| error.to_string())?;
        let mut number = 1;
        loop {
            let filename = if number == 1 {
                "catrealm-game-processes.json".to_owned()
            } else {
                format!("catrealm-game-processes ({number}).json")
            };
            let path = downloads.join(&filename);
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut file) => {
                    if let Err(error) = file.write_all(&json) {
                        drop(file);
                        let _ = std::fs::remove_file(&path);
                        return Err(error.to_string());
                    }
                    return Ok(filename);
                }
                Err(error) if error.kind() == ErrorKind::AlreadyExists => number += 1,
                Err(error) => return Err(error.to_string()),
            }
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn set_game_activity_enabled(app: AppHandle, enabled: bool) -> Result<Value, String> {
    let state = app.state::<AppState>();
    state.settings.lock().unwrap().game_activity_enabled = enabled;
    state.save();

    if !cfg!(target_os = "windows") {
        state.game_activity.enabled.store(false, Ordering::SeqCst);
        return Ok(state.game_activity.set_state(GameActivityStatePatch {
            enabled: Some(false),
            status: Some("unsupported"),
            activity_set: true,
            activity: None,
            last_error_set: true,
            last_error: None,
        }));
    }

    state.game_activity.enabled.store(enabled, Ordering::SeqCst);
    if !enabled {
        return Ok(state.game_activity.set_state(GameActivityStatePatch {
            enabled: Some(false),
            status: Some("disabled"),
            activity_set: true,
            activity: None,
            last_error_set: true,
            last_error: None,
        }));
    }

    state.game_activity.set_state(GameActivityStatePatch {
        enabled: Some(true),
        status: Some("detecting"),
        activity_set: false,
        activity: None,
        last_error_set: true,
        last_error: None,
    });
    state.game_activity.ensure_poller(app.clone());
    refresh_on_worker(app, false).await
}

#[tauri::command]
pub async fn invalidate_game_activity_catalog(app: AppHandle) -> Result<Value, String> {
    let detector_state = refresh_on_worker(app, true).await?;
    Ok(json!({ "ok": true, "state": detector_state }))
}

async fn refresh_on_worker(app: AppHandle, invalidate_catalog: bool) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>().game_activity.refresh_once(invalidate_catalog);
        let _ = app.emit("game-activity-state", &state);
        state
    })
    .await
    .map_err(|error| error.to_string())
}

#[cfg(windows)]
fn detect_windows_game_activity(catalog: &GameActivityCatalog) -> Result<Option<GameActivity>, String> {
    let mut matches = crate::windows_process::snapshot()?
        .into_iter()
        .filter_map(|process| {
            let catalog_entry = catalog.lookup(&process.name)?;
            Some(GameActivity {
                activity_type: "Playing",
                activity_text: catalog_entry.to_owned(),
                activity_started_at: crate::windows_process::started_at(process.pid),
                process_name: process.name,
                process_id: process.pid,
            })
        })
        .collect::<Vec<_>>();

    matches.sort_by(|a, b| {
        b.activity_started_at
            .unwrap_or(0)
            .cmp(&a.activity_started_at.unwrap_or(0))
            .then_with(|| b.process_id.cmp(&a.process_id))
    });
    Ok(matches.into_iter().next())
}
