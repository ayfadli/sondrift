import { keysOf, written, type ActionId } from '../actions';
import { Arrow, Menu, type Item } from '../components/Menu';
import { folderOf, when } from '../format';
import { join, t } from '../i18n';
import { projectName, type Session, type State } from '../session';

/** The name of the project, whether it is saved, and everything that can be done with it. */
export function ProjectMenu({ session, state }: { session: Session; state: State }) {
  const { project, recent, preferences, system } = state;
  const keys = (id: ActionId) => written(keysOf(id, preferences.shortcuts), system.mac);
  const others = recent.projects.filter((p) => p.path !== project.path);
  const items: Item[] = [
    { label: t('New project'), keys: keys('new'), onChoose: () => void session.newProject() },
    { label: t('Open project…'), keys: keys('open'), onChoose: () => void session.openProject() },
    'line',
    {
      label: t('Save'),
      keys: keys('save'),
      disabled: !project.changed,
      onChoose: () => void session.save(),
    },
    { label: t('Save as…'), keys: keys('save-as'), onChoose: () => void session.saveAs() },
  ];
  if (project.path) {
    const { path } = project;
    items.push({
      label: system.mac ? t('Show in Finder') : t('Show in folder'),
      onChoose: () => session.reveal(path),
    });
  }
  if (others.length) items.push('line', { heading: t('Recent projects') });
  for (const { path, used, missing } of others.slice(0, 6)) {
    items.push({
      label: projectName(path),
      detail: missing
        ? t('Not found in {folder}', { folder: folderOf(path) })
        : join(when(used), folderOf(path)),
      disabled: missing,
      onChoose: () => void session.openProject(path),
    });
  }
  return (
    <div className="project">
      <h1>
        <Menu label={t('Project {name}', { name: project.name })} className="name" items={items}>
          <span dir="auto">{project.name}</span>
          <Arrow />
        </Menu>
      </h1>
      <p role="status">{saved(state)}</p>
    </div>
  );
}

function saved({ project, docs, preferences }: State): string {
  if (!project.path) {
    return docs.length ? t('Kept for next time, not saved as a file') : t('New project');
  }
  if (!project.changed) return t('Saved in {folder}', { folder: folderOf(project.path) });
  return preferences.general.autosave ? t('Saving') : t('Has changes that are not saved');
}
