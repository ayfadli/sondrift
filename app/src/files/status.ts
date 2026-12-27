import { fileName, level, progressText } from '../format';
import { join, t } from '../i18n';
import { said } from '../messages';
import { isCurrent, type Doc } from '../session';

export type Tone = 'plain' | 'working' | 'done' | 'wrong';

/** Where a file stands, in a few words. */
export function status(doc: Doc): { text: string; tone: Tone } {
  if (doc.missing) return { text: t('File not found'), tone: 'wrong' };
  if (doc.busy) return { text: progressText(doc.busy.task, doc.busy.progress), tone: 'working' };
  if (doc.queued) return { text: t('Waiting'), tone: 'working' };
  if (doc.failure) return { text: said(doc.failure.message), tone: 'wrong' };
  if (doc.exported) {
    return { text: t('Saved as {name}', { name: fileName(doc.exported.output) }), tone: 'done' };
  }
  if (isCurrent(doc)) {
    const loudness = doc.cleaned?.sound.loudness.integrated ?? null;
    return { text: join(t('Cleaned up'), level(loudness, 'LUFS')), tone: 'done' };
  }
  return { text: doc.cleaned ? t('Settings changed') : t('Not cleaned up'), tone: 'plain' };
}
