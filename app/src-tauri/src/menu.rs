//! The menu bar of macOS. The page says what is in it, because it also owns the shortcuts.

use serde::Deserialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu, SubmenuBuilder};
#[cfg(target_os = "macos")]
use tauri::Emitter;
#[cfg(target_os = "macos")]
use tauri::Manager;
use tauri::{AppHandle, Wry};

use crate::failure::Failure;
use crate::words::say;

const QUIT: &str = "quit";
/// Sent to the page with the name of the chosen action.
#[cfg(target_os = "macos")]
const EVENT: &str = "menu";

#[derive(Debug, Clone, Deserialize)]
pub struct Section {
    /// `OWN` and `EDIT` also get items of the system.
    id: String,
    title: String,
    /// Groups are divided by lines.
    groups: Vec<Vec<Item>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Item {
    action: String,
    label: String,
    /// For example `CmdOrCtrl+Shift+S`. Keys that also type text are left to the page.
    keys: Option<String>,
    enabled: bool,
}

/// The section that goes into the menu with the name of the app.
const OWN: &str = "app";
const EDIT: &str = "edit";

fn section(app: &AppHandle, section: &Section) -> tauri::Result<Submenu<Wry>> {
    let menu = Submenu::new(app, &section.title, true)?;
    for (number, group) in section.groups.iter().enumerate() {
        if number > 0 {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        for item in group {
            let keys = item.keys.as_deref();
            menu.append(&MenuItem::with_id(
                app,
                &item.action,
                &item.label,
                item.enabled,
                keys,
            )?)?;
        }
    }
    if section.id == EDIT {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        menu.append(&PredefinedMenuItem::cut(app, Some(&say(app, "Cut")))?)?;
        menu.append(&PredefinedMenuItem::copy(app, Some(&say(app, "Copy")))?)?;
        menu.append(&PredefinedMenuItem::paste(app, Some(&say(app, "Paste")))?)?;
        menu.append(&PredefinedMenuItem::select_all(
            app,
            Some(&say(app, "Select All")),
        )?)?;
    }
    Ok(menu)
}

pub fn build(app: &AppHandle, sections: &[Section]) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    // The system's own Quit ends the app at once, without the question that closing the window
    // leads to.
    let quit = MenuItem::with_id(app, QUIT, say(app, "Quit Sondrift"), true, Some("Cmd+Q"))?;
    let (own, others): (Vec<_>, Vec<_>) = sections.iter().partition(|s| s.id == OWN);
    let first = match own.first() {
        Some(own) => section(app, own)?,
        None => Submenu::new(app, "Sondrift", true)?,
    };
    first.append_items(&[
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::services(app, Some(&say(app, "Services")))?,
        &PredefinedMenuItem::separator(app)?,
        &PredefinedMenuItem::hide(app, Some(&say(app, "Hide Sondrift")))?,
        &PredefinedMenuItem::hide_others(app, Some(&say(app, "Hide Others")))?,
        &PredefinedMenuItem::show_all(app, Some(&say(app, "Show All")))?,
        &PredefinedMenuItem::separator(app)?,
        &quit,
    ])?;
    menu.append(&first)?;
    for part in others {
        menu.append(&section(app, part)?)?;
    }
    let window = SubmenuBuilder::new(app, say(app, "Window"))
        .minimize_with_text(say(app, "Minimize"))
        .maximize_with_text(say(app, "Zoom"))
        .fullscreen_with_text(say(app, "Full Screen"))
        .build()?;
    menu.append(&window)?;
    Ok(menu)
}

#[cfg(target_os = "macos")]
pub fn chosen(app: &AppHandle, action: &str) {
    if action == QUIT {
        for window in app.webview_windows().values() {
            let _ = window.close();
        }
    } else {
        let _ = app.emit(EVENT, action);
    }
}

#[tauri::command]
pub async fn set_menu(app: AppHandle, sections: Vec<Section>) -> Result<(), Failure> {
    if cfg!(target_os = "macos") {
        app.set_menu(build(&app, &sections)?)?;
    }
    Ok(())
}
