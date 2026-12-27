/**
 * Texts that belong to the Rust side. It writes in English, also into the history, and the page
 * translates what it shows. The system's dialogs and menus get their words from here.
 */

import { api } from './api';
import { later, t } from './i18n';

/** What the Rust side may say, as it is written in `failure.rs` and in the engine. */
export const SAID: string[] = [
  later('Something went wrong in the app.'),
  later('Allow Sondrift to use this folder in System Settings, Privacy & Security, Files and Folders. Or choose another folder.'),
  later('Check the permissions of the folder, or choose another one.'),
  later('Free some room, or choose another folder for temporary files in Settings, Storage.'),
  later('The disk is full.'),
  later('The system does not allow Sondrift to use this file or folder.'),
  later('A file or folder is no longer where it was.'),
  later('Connect the drive it is on, or look for the file under Files.'),
  later('This folder is on a disk that can only be read.'),
  later('Choose a folder on another disk.'),
  later('The system reported an error.'),
  later('The installed FFmpeg cannot write this format.'),
  later('Choose another format in Settings, Audio.'),
  later('This video format cannot hold the original picture or one of its tracks.'),
  later('Export it as MKV, which holds almost everything, or keep the format of the original.'),
  later('{tool} stopped with an error.'),
  later('Try again. If it happens with this file only, the file may be damaged.'),
  later('This file is not audio or video that Sondrift can read.'),
  later('Check that it plays in another app. If it does, convert it to WAV or MP4 there.'),
  later('This video has no sound, so there is nothing to clean up.'),
  later('The audio track is empty.'),
  later('If the file has several tracks, choose another one.'),
  later('The file is no longer where it was.'),
  later('Connect the drive it is on, or choose another folder in Settings, Export.'),
  later('The finished file was not right, so it was deleted.'),
  later('Your original is unchanged. Try another format, and please report this.'),
  later('The project is no longer where it was.'),
  later('Open it from its new place.'),
  later('Update Sondrift to open it.'),
  later('This project was made with a newer version of Sondrift.'),
  later('This file is not a Sondrift project, or it is damaged.'),
  later('{tool} was not found. It is part of FFmpeg, which reads and writes the files. Install FFmpeg, or set {variable} to the full path of {tool}.'),
  later('The folder {folder} cannot be found.'),
  later('{file} already exists; choose another name.'),
  later('The export cannot replace the original recording; choose another name.'),
  later('There is not enough room in {folder}: about {needed} is needed and {free} is free.'),
  later('Invalid setting: MP3 holds at most two channels; choose another format or mix to mono.'),
  later('Temporary files go to the usual folder this time, because the one in Settings cannot be used.'),
  later('Parts of the source are damaged and may be missing or distorted.'),
  later('The source ends {missing} s earlier than it claims to.'),
  later('Reduced from {before} Hz to {after} Hz.'),
  later('Too quiet to measure, so loudness was not changed.'),
  later('The result is {n} LU quieter than the target: going further would need heavier limiting.'),
  later('The result is {n} LU quieter than the target.'),
  later('The result is {n} LU louder than the target.'),
  later('True peak is {peak} dBTP and may clip.'),
  later('Compressing the audio raised its true peak to {peak} dBTP, above {ceiling} dBTP.'),
  later('This format cannot hold these extra data tracks, so they were left out: {tracks}.'),
];

const plain = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PATTERNS = SAID.filter((text) => text.includes('{')).map((text) => {
  const parts = text.split(/\{(\w+)\}/);
  return {
    text,
    names: parts.filter((_, i) => i % 2 === 1),
    pattern: new RegExp(`^${parts.map((p, i) => (i % 2 ? '(.+?)' : plain(p))).join('')}$`),
  };
});

/** A message of the Rust side in the chosen language, or as it is if it is not known here. */
export function said(message: string): string {
  for (const { text, names, pattern } of PATTERNS) {
    const values = pattern.exec(message)?.slice(1);
    if (values) return t(text, Object.fromEntries(names.map((name, i) => [name, values[i]!])));
  }
  return t(message);
}

/** The words in `say` on the Rust side. */
export const NATIVE: string[] = [
  later('Export'),
  later('Import recordings or videos'),
  later('Where is {name}?'),
  later('Open a project'),
  later('Save the project'),
  later('Sondrift project'),
  later('Stop and quit?'),
  later('A file is still being worked on. Nothing half finished is kept.'),
  later('Stop and quit'),
  later('Keep going'),
  later('Quit Sondrift'),
  later('Services'),
  later('Hide Sondrift'),
  later('Hide Others'),
  later('Show All'),
  later('Cut'),
  later('Copy'),
  later('Paste'),
  later('Select All'),
  later('Window'),
  later('Minimize'),
  later('Zoom'),
  later('Full Screen'),
];

/** Gives them to the Rust side in the language that the page uses now. */
export const tellWords = (): Promise<void> =>
  api.setWords(Object.fromEntries(NATIVE.map((text) => [text, t(text)])));
