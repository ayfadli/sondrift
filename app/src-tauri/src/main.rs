//! The desktop app: a window whose page calls the commands in [`commands`].

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod about;
mod commands;
mod data;
mod failure;
mod menu;
mod preferences;
mod project;
mod records;
mod results;
mod store;
mod words;
mod workspace;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, PoisonError};

use sondrift_core::Tools;
#[cfg(target_os = "macos")]
use tauri::Emitter;
use tauri::{App, Manager, RunEvent, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

use commands::{Beginning, Waiting};
use data::Data;
use preferences::Preferences;
use words::{say, Words};
use workspace::Workspace;

/// Whether the question about quitting is open, so that it is not asked twice.
static ASKING: AtomicBool = AtomicBool::new(false);

/// Makes the workspace in the wished folder, or in the usual one if that is not possible.
fn begin(app: &App, wishes: &Preferences) -> (Option<Workspace>, Beginning) {
    let mut beginning = Beginning::default();
    let start = |root: &Path| Workspace::new(Tools::locate()?, root);
    if let Some(wished) = &wishes.processing.scratch {
        // A folder of its own, because the wished one may hold other things.
        let result = match wished.is_dir() {
            true => start(&wished.join("Sondrift temporary files")),
            false => Err(sondrift_core::Error::NoFolder(wished.clone())),
        };
        match result {
            Ok(workspace) => return (Some(workspace), beginning),
            Err(error) => beginning.notices.push((
                "Temporary files go to the usual folder this time, because the one in Settings cannot be used.".into(),
                error.into(),
            )),
        }
    }
    let usual = app.path().app_cache_dir().map_err(|e| e.to_string());
    match usual.and_then(|root| start(&root).map_err(|e| e.to_string())) {
        Ok(workspace) => (Some(workspace), beginning),
        // Without FFmpeg or a place for temporary files nothing works. The page then only says why.
        Err(problem) => {
            beginning.problem = Some(problem);
            (None, beginning)
        }
    }
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(|app| menu::build(app, &[]))
        .on_menu_event(|app, event| menu::chosen(app, event.id().as_ref()));
    let app = builder
        .manage(Words::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            commands::startup,
            commands::finish_introduction,
            commands::launch_files,
            commands::set_preferences,
            commands::restart,
            commands::pick_files,
            commands::pick_file,
            commands::pick_folder,
            commands::pick_project,
            commands::pick_project_name,
            commands::open_project,
            commands::save_project,
            commands::save_draft,
            commands::recent,
            commands::clear_recent,
            commands::check,
            commands::open,
            commands::close,
            commands::cancel,
            commands::release,
            commands::load,
            commands::recall,
            commands::spectrogram,
            commands::thumbnail,
            commands::playable,
            commands::reveal,
            commands::browse,
            commands::clean,
            commands::attempt,
            commands::export,
            commands::storage,
            commands::clear_results,
            commands::history,
            commands::clear_history,
            commands::about,
            menu::set_menu,
            words::set_words,
        ])
        .setup(|app| {
            let data = Data::open(&app.path().app_data_dir()?)?;
            let wishes = data.preferences();
            let (workspace, beginning) = begin(app, &wishes);
            if let Some(workspace) = workspace {
                let scope = app.asset_protocol_scope();
                scope.allow_directory(workspace.folder(), false)?;
                workspace.follow(&wishes);
                app.manage(Arc::new(workspace));
            }
            app.manage(beginning);
            app.manage(data);
            let files = std::env::args_os().skip(1).map(PathBuf::from);
            let waiting = Waiting::default();
            let files = files.filter(|p| p.is_file()).collect();
            *waiting.0.lock().unwrap_or_else(PoisonError::into_inner) = files;
            app.manage(waiting);
            for window in app.webview_windows().values() {
                commands::show_as_wished(window, &wishes);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            let app = window.app_handle().clone();
            if let WindowEvent::ThemeChanged(theme) = event {
                if let Some(window) = app.get_webview_window(window.label()) {
                    commands::color_window(&window, *theme);
                }
            }
            let WindowEvent::CloseRequested { api, .. } = event else {
                return;
            };
            let shared = app.try_state::<Arc<Workspace>>();
            if shared.is_some_and(|w| w.is_busy()) {
                api.prevent_close();
                // The question belongs to the window, which may be minimized.
                let _ = window.unminimize();
                let _ = window.set_focus();
                if ASKING.swap(true, Ordering::Relaxed) {
                    return;
                }
                window
                    .dialog()
                    .message(say(
                        &app,
                        "A file is still being worked on. Nothing half finished is kept.",
                    ))
                    .title(say(&app, "Stop and quit?"))
                    .parent(window)
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        say(&app, "Stop and quit"),
                        say(&app, "Keep going"),
                    ))
                    .show(move |quit| {
                        ASKING.store(false, Ordering::Relaxed);
                        if quit {
                            app.exit(0);
                        }
                    });
            }
        })
        .build(tauri::generate_context!())
        .expect("the window could not be created");
    app.run(|app, event| match event {
        RunEvent::Exit => {
            if let Some(shared) = app.try_state::<Arc<Workspace>>() {
                shared.shut_down();
            }
        }
        // Files opened from Finder, or dropped on the icon in the Dock.
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let paths = urls.iter().filter_map(|u| u.to_file_path().ok());
            if let Some(waiting) = app.try_state::<Waiting>() {
                let mut waiting = waiting.0.lock().unwrap_or_else(PoisonError::into_inner);
                waiting.extend(paths);
            }
            // The page fetches them, now or once it is there.
            let _ = app.emit("files-waiting", ());
        }
        _ => {}
    });
}
