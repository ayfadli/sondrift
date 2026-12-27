//! What the page can ask for.
//!
//! The page never handles file contents. It refers to open files by the number that [`open`] gave
//! them, and may only read files that were opened or made here.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use sondrift_core::pipeline::{Progress, Settings, Stage};
use sondrift_core::preview::Spectrogram;
use sondrift_core::Error;
use tauri::ipc::{Channel, Response};
use tauri::window::Color;
use tauri::{AppHandle, LogicalSize, Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_store::StoreExt;

use crate::about::{self, About};
use crate::data::Data;
use crate::failure::Failure;
use crate::preferences::{most_jobs, Preferences, Theme};
use crate::project::{self, Draft, Media};
use crate::records::{Action, Event, Recent};
use crate::results::Usage;
use crate::store;
use crate::words::say;
use crate::workspace::{Exported, Opened, Sound, Version, Workspace};

type Shared<'a> = State<'a, Arc<Workspace>>;
type Answer<T> = Result<T, Failure>;

impl From<tauri::Error> for Failure {
    fn from(error: tauri::Error) -> Self {
        Failure::internal(error)
    }
}

/// Runs slow work away from the window's thread.
async fn away<T: Send + 'static>(job: impl FnOnce() -> T + Send + 'static) -> Answer<T> {
    Ok(tauri::async_runtime::spawn_blocking(job).await?)
}

async fn work<T: Send + 'static>(
    shared: &Shared<'_>,
    job: impl FnOnce(&Workspace) -> Result<T, Error> + Send + 'static,
) -> Answer<T> {
    let shared = Arc::clone(shared.inner());
    Ok(away(move || job(&shared)).await??)
}

/// Passes on only progress that can be seen, instead of a message for every block of audio.
fn sender(channel: Channel<Progress>) -> impl FnMut(Progress) {
    let mut last: Option<(Stage, i64)> = None;
    move |progress| {
        let step = (
            progress.stage,
            (progress.fraction.unwrap_or(-1.0) * 200.0) as i64,
        );
        if last != Some(step) {
            last = Some(step);
            // Fails only when the page is gone, and then nobody is watching.
            let _ = channel.send(progress);
        }
    }
}

// Starting

/// What went wrong while starting, and how the app got by.
#[derive(Default)]
pub struct Beginning {
    /// Why the app cannot work at all.
    pub problem: Option<String>,
    /// What happened, and why.
    pub notices: Vec<(String, Failure)>,
}

/// Files that the system asked the app to open before the page was there.
#[derive(Default)]
pub struct Waiting(pub Mutex<Vec<PathBuf>>);

/// What the page has to know before it can draw anything.
#[derive(Serialize)]
pub struct Startup {
    problem: Option<String>,
    notices: Vec<(String, Failure)>,
    /// Whether the introduction was never finished or skipped on this computer.
    introduce: bool,
    preferences: Preferences,
    draft: Option<Draft>,
    recent: Recent,
    system: System,
}

#[derive(Serialize)]
struct System {
    mac: bool,
    cores: usize,
    most_jobs: usize,
    /// Not every FFmpeg can write MP3.
    mp3: bool,
}

/// Kept in the app's data folder.
const STORE: &str = "state.json";
const INTRODUCED: &str = "introduced";

#[tauri::command]
pub async fn startup(app: AppHandle) -> Answer<Startup> {
    let introduced = app.store(STORE).ok().and_then(|s| s.get(INTRODUCED));
    away(move || {
        let beginning = app.state::<Beginning>();
        let data = app.state::<Data>();
        let workspace = app.try_state::<Arc<Workspace>>();
        Startup {
            problem: beginning.problem.clone(),
            notices: beginning.notices.clone(),
            introduce: introduced != Some(true.into()),
            preferences: data.preferences(),
            draft: data.draft(),
            recent: data.recent(),
            system: System {
                mac: cfg!(target_os = "macos"),
                cores: sondrift_core::all_cores(),
                most_jobs: most_jobs(),
                mp3: workspace.is_some_and(|w| w.tools().has_encoder("libmp3lame")),
            },
        }
    })
    .await
}

/// Remembers that the introduction was finished or skipped.
#[tauri::command]
pub fn finish_introduction(app: AppHandle) {
    let saved = app.store(STORE).and_then(|store| {
        store.set(INTRODUCED, true);
        store.save()
    });
    // Nobody can do anything about it at that moment. It only means being introduced again.
    if let Err(error) = saved {
        eprintln!("The end of the introduction was not saved: {error}");
    }
}

/// Files that the app was started with, or was asked to open meanwhile.
#[tauri::command]
pub fn launch_files(waiting: State<Waiting>) -> Vec<PathBuf> {
    std::mem::take(&mut waiting.0.lock().unwrap_or_else(PoisonError::into_inner))
}

// Preferences

/// On a Mac the title bar shows the color of the window behind it. These are `--ground` in the
/// page's `styles.css`.
pub fn color_window(window: &WebviewWindow, theme: tauri::Theme) {
    let ground = match theme {
        tauri::Theme::Light => Color(0xed, 0xf0, 0xe8, 0xff),
        _ => Color(0x0b, 0x0f, 0x0d, 0xff),
    };
    let _ = window.set_background_color(Some(ground));
}

/// Makes the window follow the preferences.
pub fn show_as_wished(window: &WebviewWindow, wishes: &Preferences) {
    let theme = match wishes.appearance.theme {
        Theme::Dark => Some(tauri::Theme::Dark),
        Theme::Light => Some(tauri::Theme::Light),
        Theme::System => None,
    };
    let scale = f64::from(wishes.appearance.scale) / 100.0;
    let _ = window.set_theme(theme);
    if let Some(theme) = theme.or_else(|| window.theme().ok()) {
        color_window(window, theme);
    }
    let _ = window.set_zoom(scale);
    // Everything has to fit at every scale, but the window has to fit on the screen too.
    let screen = window.current_monitor().ok().flatten();
    let screen = screen.map(|m| m.size().to_logical::<f64>(m.scale_factor()));
    let fit = |wanted: f64, most: Option<f64>| wanted.min(most.unwrap_or(wanted));
    let _ = window.set_min_size(Some(LogicalSize::new(
        fit(940.0 * scale, screen.map(|s| s.width - 40.0)),
        fit(620.0 * scale, screen.map(|s| s.height - 100.0)),
    )));
}

#[tauri::command]
pub async fn set_preferences(
    window: WebviewWindow,
    data: State<'_, Data>,
    shared: Shared<'_>,
    preferences: serde_json::Value,
) -> Answer<Preferences> {
    let saved = data.set_preferences(Preferences::from_saved(&preferences))?;
    show_as_wished(&window, &saved);
    let wishes = saved.clone();
    work(&shared, move |w| {
        w.follow(&wishes);
        Ok(())
    })
    .await?;
    Ok(saved)
}

/// Starts the app again, for a new place of the temporary files.
#[tauri::command]
pub fn restart(app: AppHandle) {
    app.request_restart();
}

// Dialogs

async fn pick<T: Send + 'static>(
    app: &AppHandle,
    title: String,
    ask: impl FnOnce(FileDialogBuilder<tauri::Wry>) -> T + Send + 'static,
) -> Answer<T> {
    let dialog = app.dialog().file().set_title(title);
    away(move || ask(dialog)).await
}

fn path(picked: Option<tauri_plugin_dialog::FilePath>) -> Option<PathBuf> {
    picked.and_then(|p| p.into_path().ok())
}

#[tauri::command]
pub async fn pick_files(app: AppHandle) -> Answer<Vec<PathBuf>> {
    pick(&app, say(&app, "Import recordings or videos"), |dialog| {
        let picked = dialog.blocking_pick_files().unwrap_or_default();
        picked.into_iter().filter_map(|p| path(Some(p))).collect()
    })
    .await
}

/// Looks for a file that was moved or renamed.
#[tauri::command]
pub async fn pick_file(app: AppHandle, name: String, folder: PathBuf) -> Answer<Option<PathBuf>> {
    let title = say(&app, "Where is {name}?").replace("{name}", &name);
    pick(&app, title, move |dialog| {
        let near = folder.ancestors().find(|f| f.is_dir());
        path(match near {
            Some(near) => dialog.set_directory(near).blocking_pick_file(),
            None => dialog.blocking_pick_file(),
        })
    })
    .await
}

#[tauri::command]
pub async fn pick_folder(app: AppHandle, title: String) -> Answer<Option<PathBuf>> {
    pick(&app, title, |d| path(d.blocking_pick_folder())).await
}

/// The folder for projects that is set, or the user's documents.
fn project_folder(app: &AppHandle) -> Option<PathBuf> {
    let wished = app.state::<Data>().preferences().general.project_folder;
    let wished = wished.filter(|f| f.is_dir());
    wished.or_else(|| app.path().document_dir().ok())
}

#[tauri::command]
pub async fn pick_project(app: AppHandle) -> Answer<Option<PathBuf>> {
    let folder = project_folder(&app);
    let kind = say(&app, "Sondrift project");
    pick(&app, say(&app, "Open a project"), move |mut dialog| {
        if let Some(folder) = folder {
            dialog = dialog.set_directory(folder);
        }
        let kinds = [project::EXTENSION];
        path(dialog.add_filter(kind, &kinds).blocking_pick_file())
    })
    .await
}

#[tauri::command]
pub async fn pick_project_name(app: AppHandle, name: String) -> Answer<Option<PathBuf>> {
    let folder = project_folder(&app);
    let kind = say(&app, "Sondrift project");
    pick(&app, say(&app, "Save the project"), move |mut dialog| {
        if let Some(folder) = folder {
            dialog = dialog.set_directory(folder);
        }
        let kinds = [project::EXTENSION];
        let dialog = dialog.add_filter(kind, &kinds);
        let mut chosen = path(dialog.set_file_name(name).blocking_save_file())?;
        if chosen.extension().is_none_or(|e| e != project::EXTENSION) {
            let mut name = chosen.file_name()?.to_owned();
            name.push(".");
            name.push(project::EXTENSION);
            chosen.set_file_name(name);
        }
        Some(chosen)
    })
    .await
}

// Projects

#[tauri::command]
pub async fn open_project(app: AppHandle, path: PathBuf) -> Answer<Draft> {
    away(move || {
        let project = project::read(&path)?;
        let data = app.state::<Data>();
        let limit = data.preferences().general.recent;
        let place = project.path.clone().unwrap_or(path);
        data.change_recent(|r| r.add_project(&place, store::now(), limit));
        Ok(project)
    })
    .await?
}

#[tauri::command]
pub async fn save_project(app: AppHandle, path: PathBuf, media: Vec<Media>) -> Answer<()> {
    away(move || {
        project::write(&path, &media)?;
        let data = app.state::<Data>();
        let limit = data.preferences().general.recent;
        data.change_recent(|r| r.add_project(&path, store::now(), limit));
        Ok(())
    })
    .await?
}

#[tauri::command]
pub async fn save_draft(app: AppHandle, draft: Draft) -> Answer<()> {
    Ok(away(move || app.state::<Data>().set_draft(&draft)).await??)
}

#[tauri::command]
pub async fn recent(app: AppHandle) -> Answer<Recent> {
    away(move || app.state::<Data>().recent()).await
}

#[tauri::command]
pub async fn clear_recent(app: AppHandle) -> Answer<Recent> {
    away(move || {
        let data = app.state::<Data>();
        data.change_recent(|r| *r = Recent::default());
        data.recent()
    })
    .await
}

/// Which of these files are there.
#[tauri::command]
pub async fn check(paths: Vec<PathBuf>) -> Answer<Vec<bool>> {
    away(move || paths.iter().map(|p| p.is_file()).collect()).await
}

// Media

#[tauri::command]
pub async fn open(
    app: AppHandle,
    shared: Shared<'_>,
    path: PathBuf,
    remember: bool,
) -> Answer<Opened> {
    let opened = work(&shared, move |w| w.open(&path)).await?;
    app.asset_protocol_scope().allow_file(&opened.path)?;
    if remember {
        let data = app.state::<Data>();
        let limit = data.preferences().general.recent;
        data.change_recent(|r| r.add_media(&opened.path, &opened.info, store::now(), limit));
    }
    Ok(opened)
}

#[tauri::command]
pub async fn close(shared: Shared<'_>, id: u32) -> Answer<()> {
    shared.close(id);
    Ok(())
}

#[tauri::command]
pub async fn cancel(shared: Shared<'_>, id: u32) -> Answer<()> {
    shared.cancel(id);
    Ok(())
}

#[tauri::command]
pub async fn release(shared: Shared<'_>, id: u32) -> Answer<()> {
    Ok(shared.release(id)?)
}

#[tauri::command]
pub async fn load(
    shared: Shared<'_>,
    id: u32,
    track: usize,
    progress: Channel<Progress>,
) -> Answer<Sound> {
    work(&shared, move |w| w.load(id, track, &mut sender(progress))).await
}

#[tauri::command]
pub async fn recall(
    shared: Shared<'_>,
    id: u32,
    track: usize,
    settings: Settings,
) -> Answer<Option<Sound>> {
    work(&shared, move |w| w.recall(id, track, &settings)).await
}

/// Brightness of each point, row by row from the highest frequency down.
#[tauri::command]
pub async fn spectrogram(
    shared: Shared<'_>,
    id: u32,
    version: Version,
    from: f64,
    to: f64,
    size: (usize, usize),
    gain_db: f64,
) -> Answer<Response> {
    let picture = Spectrogram {
        from,
        to,
        columns: size.0,
        rows: size.1,
        gain_db,
    };
    let points = work(&shared, move |w| w.spectrogram(id, version, picture)).await?;
    Ok(Response::new(points))
}

/// A JPEG picture, or nothing if the video is shorter.
#[tauri::command]
pub async fn thumbnail(shared: Shared<'_>, id: u32, at: f64, height: u32) -> Answer<Response> {
    let picture = work(&shared, move |w| w.thumbnail(id, at, height)).await?;
    Ok(Response::new(picture))
}

#[tauri::command]
pub async fn playable(
    data: State<'_, Data>,
    shared: Shared<'_>,
    id: u32,
    progress: Channel<Progress>,
) -> Answer<PathBuf> {
    let height = data.preferences().video.preview;
    work(&shared, move |w| {
        w.playable(id, height, &mut sender(progress))
    })
    .await
}

/// Shows a file in Finder or Explorer.
#[tauri::command]
pub async fn reveal(app: AppHandle, path: PathBuf) -> Answer<()> {
    if !path.try_exists()? {
        return Err(Error::InputNotFound(path).into());
    }
    let result = app.opener().reveal_item_in_dir(path);
    result.map_err(|e| std::io::Error::other(e).into())
}

/// Opens a page in the user's browser. The app itself never uses the network.
#[tauri::command]
pub async fn browse(app: AppHandle, url: String) -> Answer<()> {
    if !url.starts_with("https://") {
        return Err(Error::InvalidSetting("only web pages can be opened".into()).into());
    }
    let result = app.opener().open_url(url, None::<&str>);
    result.map_err(|e| std::io::Error::other(e).into())
}

// Cleaning and exporting

/// Runs a job and writes down how it went. Stopping it is not worth an entry.
async fn noted<T: Send + 'static>(
    app: &AppHandle,
    shared: &Shared<'_>,
    id: u32,
    action: Action,
    output: impl FnOnce(&T) -> Option<PathBuf>,
    job: impl FnOnce(&Workspace) -> Result<T, Error> + Send + 'static,
) -> Answer<T> {
    let (file, length) = shared.about(id)?;
    let begun = Instant::now();
    let result = work(shared, job).await;
    let failure = result.as_ref().err();
    if failure.is_none_or(|f| f.kind != crate::failure::Kind::Cancelled) {
        app.state::<Data>().note(Event {
            at: store::now(),
            action,
            file,
            output: result.as_ref().ok().and_then(output),
            length,
            took: begun.elapsed().as_secs_f64(),
            failure: failure.map(|f| f.message.clone()),
        });
    }
    result
}

#[tauri::command]
pub async fn clean(
    app: AppHandle,
    shared: Shared<'_>,
    id: u32,
    track: usize,
    settings: Settings,
    progress: Channel<Progress>,
) -> Answer<Sound> {
    let job = move |w: &Workspace| w.clean(id, track, &settings, &mut sender(progress));
    noted(&app, &shared, id, Action::Clean, |_| None, job).await
}

/// Cleans up only a section of a file that is already loaded.
#[tauri::command]
pub async fn attempt(
    shared: Shared<'_>,
    id: u32,
    settings: Settings,
    from: f64,
    length: f64,
    progress: Channel<Progress>,
) -> Answer<Sound> {
    work(&shared, move |w| {
        w.attempt(id, &settings, (from, length), &mut sender(progress))
    })
    .await
}

/// Where an export goes.
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    /// Ask with the system's dialog.
    Ask,
    /// The folder in the preferences, or the one of the original.
    Usual,
    Folder(PathBuf),
}

/// `None` if the user closed the dialog.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn export(
    app: AppHandle,
    data: State<'_, Data>,
    shared: Shared<'_>,
    id: u32,
    video: bool,
    place: Place,
    today: String,
    progress: Channel<Progress>,
) -> Answer<Option<Exported>> {
    let wishes = data.preferences();
    let written = |done: &Exported| Some(done.output.clone());
    let reveal = wishes.export.reveal && !matches!(place, Place::Folder(_));
    let done = match place {
        Place::Ask => {
            let (folder, name) = shared.suggestion(id, video, &wishes, &today)?;
            let Some((output, complete)) = ask_for_output(&app, folder, name).await? else {
                return Ok(None);
            };
            let job = move |w: &Workspace| {
                w.export(id, &output, complete, &wishes, &mut sender(progress))
            };
            noted(&app, &shared, id, Action::Export, written, job).await?
        }
        place => {
            let folder = match place {
                Place::Folder(folder) => Some(folder),
                _ => None,
            };
            let job = move |w: &Workspace| {
                let folder = folder.as_deref();
                w.export_into(id, folder, video, &wishes, &today, &mut sender(progress))
            };
            noted(&app, &shared, id, Action::Export, written, job).await?
        }
    };
    if reveal {
        // The export is finished either way.
        let _ = app.opener().reveal_item_in_dir(&done.output);
    }
    Ok(Some(done))
}

/// The chosen file, and whether the dialog has asked before replacing exactly that one.
async fn ask_for_output(
    app: &AppHandle,
    folder: PathBuf,
    name: String,
) -> Answer<Option<(PathBuf, bool)>> {
    let extension = Path::new(&name).extension().unwrap_or_default();
    let extension = extension.to_string_lossy().into_owned();
    let audio = ["wav", "flac", "m4a", "mp3"];
    let video = ["mp4", "mov", "mkv", "m4v"];
    let is_audio = audio.contains(&extension.as_str());
    let (title, all) = if is_audio {
        ("Audio", audio)
    } else {
        ("Video", video)
    };
    // The first one is the default.
    let mut formats = vec![extension.clone()];
    formats.extend(
        all.iter()
            .map(|f| f.to_string())
            .filter(|f| *f != extension),
    );
    let picked = pick(app, say(app, "Export"), move |dialog| {
        let dialog = if folder.is_dir() {
            dialog.set_directory(folder)
        } else {
            dialog
        };
        let formats: Vec<&str> = formats.iter().map(String::as_str).collect();
        let dialog = dialog.set_file_name(name).add_filter(title, &formats);
        path(dialog.blocking_save_file())
    });
    Ok(picked.await?.map(|mut output| {
        let complete = output.extension().is_some();
        if !complete {
            output.set_extension(extension);
        }
        (output, complete)
    }))
}

// Storage and history

#[derive(Serialize)]
pub struct Storage {
    /// Audio of open files.
    session: Usage,
    /// Results kept between sessions.
    results: Usage,
    /// Preferences, project draft, history and recent files.
    records: Usage,
    /// Where the first two are, and where the last is.
    root: PathBuf,
    data: PathBuf,
    /// Bytes left on the disk of `root`.
    free: Option<u64>,
}

fn storage_of(data: &Data, workspace: &Workspace) -> Storage {
    let root = workspace.folder().parent().unwrap_or(workspace.folder());
    Storage {
        session: workspace.usage(),
        results: workspace.results().usage(),
        records: data.usage(),
        root: root.to_owned(),
        data: data.folder().to_owned(),
        free: sondrift_core::free_space(root).ok(),
    }
}

#[tauri::command]
pub async fn storage(app: AppHandle) -> Answer<Storage> {
    away(move || storage_of(&app.state::<Data>(), &app.state::<Arc<Workspace>>())).await
}

/// Deletes all kept results. Open files keep theirs until they are closed.
#[tauri::command]
pub async fn clear_results(app: AppHandle) -> Answer<Storage> {
    away(move || {
        let workspace = app.state::<Arc<Workspace>>();
        workspace.forget_results();
        storage_of(&app.state::<Data>(), &workspace)
    })
    .await
}

#[tauri::command]
pub async fn history(app: AppHandle) -> Answer<Vec<Event>> {
    away(move || app.state::<Data>().history()).await
}

#[tauri::command]
pub async fn clear_history(app: AppHandle) -> Answer<()> {
    away(move || app.state::<Data>().clear_history()).await
}

#[tauri::command]
pub async fn about(app: AppHandle) -> Answer<About> {
    away(move || {
        let workspace = app.try_state::<Arc<Workspace>>();
        about::collect(workspace.as_ref().map(|w| w.tools()))
    })
    .await
}
