/**
 * Starts the installed app on Windows and uses it: from the introduction to finished exports. It must
 * find everything it needs next to itself, so it gets no other programs than those of Windows.
 *
 *   node scripts/check-installed.mjs <folder of the app> <recording> <folder for pictures>
 *
 * Only for machines that are thrown away afterwards: it changes a policy of Windows.
 */
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [folder, recording, pictures] = process.argv.slice(2).map((path) => resolve(path));
const PORT = 9333;
// Through a policy, because WebView2 ignores its environment variable in programs of an administrator.
execFileSync('reg', ['add', 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments',
  '/v', 'sondrift-desktop.exe', '/d', `--remote-debugging-port=${PORT}`, '/f']);
const windows = process.env.SystemRoot;
const env = { ...process.env, PATH: `${windows}\\System32;${windows}` };
for (const name of Object.keys(env)) if (/^(Path|SONDRIFT_.*)$/.test(name)) delete env[name];
const tool = (name, ...args) => execFileSync(join(folder, `${name}.exe`), args, { env }).toString();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

mkdirSync(pictures, { recursive: true });
const media = mkdtempSync(join(tmpdir(), 'Sondrift tést '));
const sound = join(media, 'Interview.flac');
const video = join(media, 'Garden.mp4');
copyFileSync(recording, sound);
tool('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25', '-i', recording,
  '-shortest', '-c:v', 'mpeg4', '-c:a', 'aac', video);

const app = spawn(join(folder, 'sondrift-desktop.exe'), [sound, video], { env, stdio: 'inherit' });
let ended = null;
app.on('exit', (code) => (ended = code));

/** Repeats something until it gives a result. */
async function until(what, seconds, attempt) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const result = await attempt().catch(() => null);
    if (result) return result;
    if (ended !== null) throw new Error(`the app ended with ${ended} before: ${what}`);
    if (Date.now() > end) throw new Error(`nothing after ${seconds} s: ${what}`);
    await sleep(250);
  }
}

let socket;
let calls = 0;
const waiting = new Map();
const errors = [];
function call(method, params = {}) {
  return new Promise((done, failed) => {
    waiting.set(++calls, { done, failed });
    socket.send(JSON.stringify({ id: calls, method, params }));
  });
}
async function page(expression) {
  const answer = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (answer.exceptionDetails) {
    throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
  }
  return answer.result.value;
}
async function picture(name) {
  const { data } = await call('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(pictures, `${name}.png`), Buffer.from(data, 'base64'));
}
// The navigation has a button named "Clean up", too.
const button = (names, place = '') =>
  `[...document.querySelectorAll('${place} button')].find((b) => !b.disabled && ${JSON.stringify(names)}.includes(b.innerText.trim()))`;
const press = (names, place) =>
  until(`button ${names}`, 30, () => page(`(() => { const b = ${button(names, place)}; b?.click(); return !!b; })()`));
const CLEAN = ['Clean up', 'Clean up all'];
const EXPORT = ['Export audio', 'Export video'];

async function check() {
  const target = await until('the window', 60, async () => {
    const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    return targets.find((t) => t.type === 'page' && t.url.includes('tauri'));
  });
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed; });
  socket.onmessage = ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description);
    if (method === 'Log.entryAdded' && params.entry.level === 'error') errors.push(params.entry.text);
    const call = waiting.get(id);
    if (error) call?.failed(new Error(error.message));
    else call?.done(result);
  };
  await call('Runtime.enable');
  await call('Log.enable');

  await until('the introduction', 30, () => page(`!!${button(['Skip introduction'])}`));
  await sleep(2500);
  await picture('1 introduction');
  await press(['Skip introduction']);
  await until('both files', 60, () => page(`document.querySelectorAll('.file').length === 2`));
  await sleep(1500);
  await picture('2 files');

  const about = await page(`window.__TAURI_INTERNALS__.invoke('about')`);
  console.log(about);
  if (!about.ffmpeg.path.toLowerCase().startsWith(folder.toLowerCase())) throw new Error('not the FFmpeg of the app');

  // Exports go next to the originals, because nobody can answer a dialog here.
  await page(`(async () => {
    const { invoke } = window.__TAURI_INTERNALS__;
    const { preferences } = await invoke('startup');
    preferences.export.ask = false;
    await invoke('set_preferences', { preferences });
  })()`);
  await sleep(1000);
  await page(`setTimeout(() => location.reload(), 0) && true`);
  await sleep(2000);

  for (const [name, wanted] of [['Interview', 'flac'], ['Garden', 'h264|mpeg4']]) {
    await until(name, 60, () => page(`(() => {
      const file = [...document.querySelectorAll('.file')].find((f) => f.innerText.includes('${name}'));
      file?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      return !!file;
    })()`));
    const start = Date.now();
    await press(CLEAN, '.panel');
    await until(`${name} cleaned up`, 60, () => page(`!!${button(EXPORT, '.panel')}`));
    console.log(`${name}: cleaned up in ${((Date.now() - start) / 1000).toFixed(1)} s`);
    await sleep(1500);
    await picture(`3 ${name}`);
    await press(EXPORT, '.panel');
    const output = join(media, wanted === 'flac' ? `${name}-clean.wav` : `${name}-clean.mp4`);
    await until(output, 60, async () => existsSync(output));
    await until('the end of the export', 60, () => page(`document.body.innerText.includes('${name}-clean')`));
    console.log(tool('ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,duration', '-of', 'compact', output));
    await picture(`4 ${name} exported`);
    await press(['Files']);
  }
  if (!readFileSync(recording).equals(readFileSync(sound))) throw new Error('the original was changed');
  if (errors.length) throw new Error(`errors in the page:\n${errors.join('\n')}`);
}

try {
  await check();
  console.log('The installed app works.');
} catch (error) {
  console.error(error);
  if (socket) {
    await picture('failed').catch(() => {});
    console.error(await page('document.body.innerText').catch(() => ''));
  }
  process.exitCode = 1;
}
socket?.close();
app.kill();
