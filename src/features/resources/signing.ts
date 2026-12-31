// Strong Name Signing (Visual Studio "Signing" page of .NET projects): Sign the assembly (SignAssembly), the strong
// name key file (AssemblyOriginatorKeyFile) chosen among the project's .snk/.pfx files, <New...> (a .snk generated
// here like sn -k, or a password-protected .pfx) and <Browse...> (copied into the project folder like VS), Delay sign
// only (DelaySign), and the public key and token of the selected key.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { l10n } from '../../core/l10n';
import { Edit, evaluateProperties, invoke } from '../../core/SolutionParser';
import { createStrongNameKey, hex, publicKeyFromRsa, readStrongNameKey, StrongNameKey } from '../../core/StrongName';
import { applyEdit } from '../../ui';
import { same, SolutionExplorer } from '../../views/SolutionExplorer';
import { Window, WindowSpec } from '../../windows/Window';

/** Key size of new .snk files: the one of sn.exe -k and Visual Studio's "Create Strong Name Key" dialog. */
export const defaultKeySize = 1024;

interface KeyInfo {
  bits?: number;
  publicKey?: string;
  token?: string;
  hasPrivateKey?: boolean;
  subject?: string;
  /** The .pfx is protected by a password the window does not know yet. */
  locked?: boolean;
  error?: string;
}

interface SigningState {
  project: string;
  sign: boolean;
  delaySign: boolean;
  /** AssemblyOriginatorKeyFile as written in the project (relative path). */
  keyFile: string;
  keyFiles: string[];
  key?: KeyInfo;
}

const isKeyFile = (file: string) => /\.(snk|pfx)$/i.test(file);
const isTrue = (value?: string) => (value ?? '').trim().toLowerCase() === 'true';

/** .snk/.pfx files of a project: its items and the files of its folder (relative paths). */
function keyFilesOf(project: string, files: { path: string }[]): string[] {
  const directory = path.dirname(project);
  const found = files.map(f => f.path).filter(f => isKeyFile(f) && fs.existsSync(f));
  try {
    for (const name of fs.readdirSync(directory)) if (isKeyFile(name)) found.push(path.join(directory, name));
  } catch {
    // Unreadable folder: items only.
  }
  const relative = found.map(f => path.relative(directory, f));
  return [...new Set(relative.map(r => r.toLowerCase()))].map(lower => relative.find(r => r.toLowerCase() === lower)!).sort((a, b) => a.localeCompare(b));
}

function spec(explorer: SolutionExplorer, solution: string, project: string): WindowSpec<SigningState> {
  const directory = path.dirname(project);
  const settings = () => explorer.settings(solution);
  const passwords = new Map<string, string>();
  let current: SigningState | undefined;

  async function keyInfo(file: string): Promise<KeyInfo> {
    if (!fs.existsSync(file)) return { error: l10n.t('The file "{0}" was not found.', file) };
    const show = (key: StrongNameKey, extra: Partial<KeyInfo> = {}): KeyInfo =>
      ({ bits: key.bits, publicKey: hex(key.publicKey), token: hex(key.token), hasPrivateKey: key.hasPrivateKey, ...extra });
    if (/\.snk$/i.test(file)) {
      try {
        return show(readStrongNameKey(fs.readFileSync(file)));
      } catch {
        return { error: l10n.t('The file is not a valid strong name key.') };
      }
    }
    const password = passwords.get(file.toLowerCase());
    try {
      const result = await invoke<{ modulus: string; exponent: string; subject: string; hasPrivateKey: boolean }>(solution,
        { action: 'pfxKey', project, data: { file, password } }, settings());
      const exponent = [...Buffer.from(result.exponent, 'base64')].reduce((value, byte) => value * 256 + byte, 0);
      return show(publicKeyFromRsa(Buffer.from(result.modulus, 'base64'), exponent), { hasPrivateKey: result.hasPrivateKey, subject: result.subject });
    } catch (error) {
      if (password === undefined) return { locked: true };
      return { locked: true, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function apply(values: { sign: boolean; delaySign: boolean; keyFile?: string; create?: { file: string; base64?: string; password?: string } }) {
    const edit = {
      action: 'signingSet', project,
      data: { sign: values.sign, delaySign: values.delaySign, keyFile: values.keyFile ? path.resolve(directory, values.keyFile) : undefined, create: values.create }
    } as unknown as Edit;
    return applyEdit(explorer, solution, edit, [project]);
  }

  const state = () => {
    if (!current) throw new Error(l10n.t('The window is not loaded yet.'));
    return current;
  };

  return {
    page: 'signing',
    strings: {
      title: l10n.t('Signing'), sign: l10n.t('Sign the assembly'), chooseKey: l10n.t('Choose a strong name key file:'),
      none: l10n.t('(None)'), newKey: l10n.t('<New...>'), browse: l10n.t('<Browse...>'), delaySign: l10n.t('Delay sign only'),
      delayHint: l10n.t('When delay signed, the project will not run or be debuggable.'),
      createTitle: l10n.t('Create Strong Name Key'), keyName: l10n.t('Key file name:'), protect: l10n.t('Protect my key file with a password'),
      password: l10n.t('Enter password:'), confirmPassword: l10n.t('Confirm password:'), passwordMismatch: l10n.t('The passwords do not match.'),
      passwordShort: l10n.t('The password must be at least 6 characters long.'), invalidName: l10n.t('Enter a simple name without reserved characters.'),
      publicKey: l10n.t('Public key'), token: l10n.t('Public key token'), keySize: l10n.t('Key size'), bits: l10n.t('{0} bits'),
      privateKey: l10n.t('Contains the private key'), publicOnly: l10n.t('Public key only: only delay signing is possible.'),
      subject: l10n.t('Certificate'), locked: l10n.t('This key file is protected by a password.'), unlock: l10n.t('Show the public key...'),
      unlockTitle: l10n.t('Key file password'), pfxHint: l10n.t('dotnet build cannot read password-protected .pfx files: import it into a key container or build with Visual Studio MSBuild.'),
      yes: l10n.t('Yes'), no: l10n.t('No')
    },
    async load() {
      const evaluation = await explorer.evaluation(solution, project);
      if (!['cs', 'vb', 'fs'].includes(evaluation.language) || evaluation.engine !== 'msbuild') throw new Error(l10n.t('This project type does not support signing.'));
      const properties = (await evaluateProperties(solution, project, settings(), ['SignAssembly', 'AssemblyOriginatorKeyFile', 'DelaySign'])).properties;
      const keyFile = properties.AssemblyOriginatorKeyFile ?? '';
      const keyFiles = keyFilesOf(project, evaluation.files);
      if (keyFile && !keyFiles.some(k => same(path.resolve(directory, k), path.resolve(directory, keyFile)))) keyFiles.push(keyFile);
      current = {
        project: path.basename(project), sign: isTrue(properties.SignAssembly), delaySign: isTrue(properties.DelaySign), keyFile, keyFiles,
        key: keyFile ? await keyInfo(path.resolve(directory, keyFile)) : undefined
      };
      return current;
    },
    actions: {
      set: async (values: { sign?: boolean; delaySign?: boolean; keyFile?: string }) => {
        const now = state();
        await apply({ sign: values.sign ?? now.sign, delaySign: values.delaySign ?? now.delaySign, keyFile: values.keyFile ?? now.keyFile });
      },
      newKey: async ({ name, password }: { name: string; password?: string }) => {
        const stem = name.trim().replace(/\.(snk|pfx)$/i, '');
        if (!stem || /[<>:"/\\|?*;%$@]/.test(stem) || stem.startsWith('.')) throw new Error(l10n.t('Enter a simple name without reserved characters.'));
        const file = path.join(directory, `${stem}${password ? '.pfx' : '.snk'}`);
        if (fs.existsSync(file)) throw new Error(l10n.t('The file "{0}" already exists.', path.basename(file)));
        const now = state();
        const create = password ? { file, password } : { file, base64: createStrongNameKey(defaultKeySize).toString('base64') };
        if (await apply({ sign: true, delaySign: now.delaySign, keyFile: file, create }) && password) passwords.set(file.toLowerCase(), password);
        return path.basename(file);
      },
      browse: async () => {
        const [uri] = await vscode.window.showOpenDialog({
          canSelectMany: false, defaultUri: vscode.Uri.file(directory), openLabel: l10n.t('Open'),
          filters: { [l10n.t('Key files')]: ['snk', 'pfx'], [l10n.t('All files')]: ['*'] }
        }) ?? [];
        if (!uri) return undefined;
        let file = uri.fsPath;
        if (!isKeyFile(file)) throw new Error(l10n.t('Select a .snk or .pfx key file.'));
        // Like Visual Studio, a key file outside the project folder is copied into it.
        if (!same(path.dirname(file), directory)) {
          const target = path.join(directory, path.basename(file));
          if (fs.existsSync(target) && !fs.readFileSync(target).equals(fs.readFileSync(file))) {
            throw new Error(l10n.t('The file "{0}" already exists.', path.basename(target)));
          }
          if (!await explorer.approve(target)) return undefined;
          fs.copyFileSync(file, target);
          file = target;
        }
        const now = state();
        await apply({ sign: true, delaySign: now.delaySign, keyFile: file });
        return path.basename(file);
      },
      unlock: ({ password }: { password: string }) => {
        const now = state();
        if (now.keyFile) passwords.set(path.resolve(directory, now.keyFile).toLowerCase(), password);
      }
    },
    free: ['unlock']
  };
}

/** Opens the Signing window of a .NET project. */
export function openSigning(explorer: SolutionExplorer, solution: string, project: string): Window<SigningState> {
  return Window.open(`signing:${project.toLowerCase()}`, l10n.t('Signing - {0}', path.basename(project, path.extname(project))),
    explorer, spec(explorer, solution, project));
}
