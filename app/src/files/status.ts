import { fileName, level, progressText } from '../format';
import { isCurrent, type Doc } from '../session';

export type Tone = 'plain' | 'working' | 'done' | 'wrong';

/** Where a file stands, in a few words. */
export function status(doc: Doc): { text: string; tone: Tone } {
  if (doc.missing) return { text: 'File not found', tone: 'wrong' };
  if (doc.busy) return { text: progressText(doc.busy.task, doc.busy.progress), tone: 'working' };
  if (doc.queued) return { text: 'Waiting', tone: 'working' };
  if (doc.failure) return { text: doc.failure.message, tone: 'wrong' };
  if (doc.exported) return { text: `Saved as ${fileName(doc.exported.output)}`, tone: 'done' };
  if (isCurrent(doc)) {
    const loudness = doc.cleaned?.sound.loudness.integrated ?? null;
    return { text: `Cleaned up, ${level(loudness, 'LUFS')}`, tone: 'done' };
  }
  return { text: doc.cleaned ? 'Settings changed' : 'Not cleaned up', tone: 'plain' };
}
