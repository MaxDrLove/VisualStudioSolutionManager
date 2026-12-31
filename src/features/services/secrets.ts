// Manage User Secrets, like Visual Studio's project context command: initializes the project's UserSecretsId (as
// `dotnet user-secrets init` does) and edits secrets.json in a grid. Values never travel in the window state: the page
// asks for one value at a time (Reveal / Edit) and shows them masked otherwise; nothing is logged.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readSecrets, setSecret, userSecretsPath, validSecretKey } from '../../core/Services';
import { checkSaved } from '../../ui';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { applyChange, lower, openFile, projectName, properties } from './common';

/** UserSecretsId of the project, created when missing. Returns undefined when the user declines the project edit. */
export async function ensureUserSecretsId(explorer: SolutionExplorer, solution: string, project: string): Promise<string | undefined> {
  const current = (await properties(explorer, solution, project, ['UserSecretsId'])).properties.UserSecretsId;
  if (current) return current;
  if (!await explorer.approve(project)) return undefined;
  const id = crypto.randomUUID();
  await applyChange(explorer, solution, project, { properties: { UserSecretsId: id } }, l10n.t('Initializing user secrets...'));
  return id;
}

export async function openUserSecrets(explorer: SolutionExplorer, solution: string, project: string): Promise<Window | undefined> {
  const key = `userSecrets:${lower(project)}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  const id = await ensureUserSecretsId(explorer, solution, project);
  if (!id) return undefined;
  const file = userSecretsPath(id);
  const name = projectName(project);
  const text = () => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const write = (content: string) => {
    checkSaved([file]);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const entries = () => readSecrets(text());
  const find = (name: string) => entries().find(e => e.key.toLowerCase() === String(name ?? '').toLowerCase());

  return Window.open(key, l10n.t('User Secrets: {0}', name), explorer, {
    page: 'userSecrets',
    strings: {
      title: l10n.t('Manage User Secrets: {0}', '{0}'), id: l10n.t('UserSecretsId: {0}', '{0}'), file: l10n.t('Secrets file: {0}', '{0}'),
      add: l10n.t('Add Secret'), open: l10n.t('Open secrets.json'), refresh: l10n.t('Refresh'), key: l10n.t('Key'), value: l10n.t('Value'),
      reveal: l10n.t('Show'), hide: l10n.t('Hide'), edit: l10n.t('Edit'), remove: l10n.t('Remove'), save: l10n.t('Save'),
      filter: l10n.t('Filter secrets'), noSecrets: l10n.t('No user secrets yet. Secrets are stored outside the project folder, in your user profile, and are never committed.'),
      noFile: l10n.t('secrets.json does not exist yet: it is created with the first secret.'), invalidKey: l10n.t('Invalid key: sections are separated with ":".'),
      duplicate: l10n.t('A secret named "{0}" already exists.', '{0}'), confirmRemove: l10n.t('Remove the secret "{0}"?', '{0}'),
      count: l10n.t('{0} secrets', '{0}'), nested: l10n.t('nested'),
      hint: l10n.t('Nested sections are shown with ":" like the configuration keys (ConnectionStrings:Default). Values stay hidden until you show them.')
    },
    load: async () => ({
      name, id, file, exists: fs.existsSync(file),
      secrets: entries().map(e => ({ key: e.key, nested: e.path.length > 1 }))
    }),
    actions: {
      reveal: ({ key }: { key: string }) => find(key)?.value ?? null,
      set: ({ key, value, previous }: { key: string; value: string; previous?: string }) => {
        const name = String(key ?? '').trim();
        if (!validSecretKey(name)) throw new Error(l10n.t('Invalid key: sections are separated with ":".'));
        let content = text();
        if (previous && previous.toLowerCase() !== name.toLowerCase()) {
          if (find(name)) throw new Error(l10n.t('A secret named "{0}" already exists.', name));
          content = setSecret(content, previous, undefined);
        } else if (!previous && find(name)) throw new Error(l10n.t('A secret named "{0}" already exists.', name));
        write(setSecret(content, name, String(value ?? '')));
      },
      remove: ({ key }: { key: string }) => {
        if (find(key)) write(setSecret(text(), key, undefined));
      },
      open: async () => {
        if (!fs.existsSync(file)) write('{\n}\n');
        await openFile(file);
      },
      refresh: () => undefined
    },
    free: ['reveal', 'open', 'refresh']
  });
}

