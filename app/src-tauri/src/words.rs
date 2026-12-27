//! The words of the system's dialogs and menus. The page has them in every language and passes on
//! the ones for the language it uses, see `messages.ts`.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

use tauri::{AppHandle, Manager, State};

/// From the English text to the one in the chosen language.
#[derive(Default)]
pub struct Words(Mutex<HashMap<String, String>>);

#[tauri::command]
pub fn set_words(known: State<Words>, words: HashMap<String, String>) {
    *known.0.lock().unwrap_or_else(PoisonError::into_inner) = words;
}

/// The text in the language of the page, or in English as long as the page has said nothing.
pub fn say(app: &AppHandle, text: &str) -> String {
    let known = app.try_state::<Words>();
    let word = known.and_then(|k| {
        let words = k.0.lock().unwrap_or_else(PoisonError::into_inner);
        words.get(text).cloned()
    });
    word.unwrap_or_else(|| text.to_owned())
}
