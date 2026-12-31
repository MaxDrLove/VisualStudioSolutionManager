// Certificate Manager: the ASP.NET Core HTTPS development certificate (`dotnet dev-certs https`: check, trust, clean,
// create, export to .pfx or PEM) and the certificate files used by the project (.pfx/.pem/... files of the project folder
// and Kestrel certificates configured in appsettings*.json) with their subject, names and validity.
// Passwords are never sent to the page state nor logged.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { invoke } from '../../core/SolutionParser';
import { parseJson } from '../../core/JsonEdit';
import { certificateExtensions, DevCertificate, devCertStatus, kestrelCertificates, parseDevCertificates } from '../../core/Services';
import { SolutionExplorer } from '../../views/SolutionExplorer';
import { Window } from '../../windows/Window';
import { l10n } from '../../core/l10n';
import { failure, lower, openFile, pickFile, projectName, runLogged } from './common';

interface CertificateInfo {
  subject: string;
  issuer: string;
  thumbprint: string;
  notBefore: string;
  notAfter: string;
  hasPrivateKey: boolean;
  dnsNames: string[];
  development: boolean;
}

interface DevStatus {
  status: 'trusted' | 'missing' | 'untrusted' | 'unknown';
  certificates: DevCertificate[];
  message: string;
  checked: string;
}

/** Status of the development certificate (no machine change). */
export async function devCertificateStatus(cwd: string): Promise<DevStatus> {
  const trust = await runLogged('dotnet', ['dev-certs', 'https', '--check', '--trust'], cwd, { timeout: 120000 });
  let status = devCertStatus(trust.code);
  if (status === 'unknown') {
    const check = await runLogged('dotnet', ['dev-certs', 'https', '--check'], cwd, { timeout: 120000 });
    if (check.code === 6) status = 'missing';
  }
  const readable = await runLogged('dotnet', ['dev-certs', 'https', '--check-trust-machine-readable'], cwd, { timeout: 120000 });
  const certificates = parseDevCertificates(readable.stdout) ?? [];
  if (status === 'unknown' && certificates.length) status = certificates.some(c => /full/i.test(c.trustLevel)) ? 'trusted' : 'untrusted';
  return {
    status, certificates, checked: new Date().toISOString(),
    message: (trust.stdout.trim() || trust.stderr.trim()).split(/\r?\n/).filter(Boolean).slice(-2).join('\n')
  };
}

/** Exports the development certificate; refused when there is none (export would create one silently). */
export async function exportDevCertificate(cwd: string, file: string, format: 'Pfx' | 'Pem', password?: string): Promise<void> {
  const status = await devCertificateStatus(cwd);
  if (status.status === 'missing') throw new Error(l10n.t('There is no HTTPS development certificate to export: create it first.'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const args = ['dev-certs', 'https', '--export-path', file, '--format', format];
  if (password) args.push('--password', password);
  else if (format === 'Pem') args.push('--no-password');
  else throw new Error(l10n.t('A password is required to export a .pfx file.'));
  const result = await runLogged('dotnet', args, cwd, { hidden: password ? [password] : [], timeout: 120000 });
  if (result.code !== 0 || !fs.existsSync(file)) throw failure(result, 'dotnet dev-certs');
}

function certificateFiles(directory: string): string[] {
  const found: string[] = [];
  const visit = (folder: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (depth < 4 && !/^(bin|obj|node_modules|\..*)$/i.test(entry.name)) visit(full, depth + 1);
      } else if (certificateExtensions.includes(path.extname(entry.name).toLowerCase())) found.push(full);
    }
  };
  visit(directory, 0);
  return found;
}

export async function openCertificates(explorer: SolutionExplorer, solution: string, project?: string): Promise<Window | undefined> {
  const key = `certificates:${lower(project ?? solution)}`;
  const existing = Window.all.get(key);
  if (existing?.panel) {
    existing.panel.reveal();
    return existing;
  }
  const directory = path.dirname(project ?? solution);
  const name = project ? projectName(project) : path.basename(solution);
  let dev: DevStatus | undefined;
  // Passwords typed in the page to open protected files (kept in memory for this window only).
  const passwords = new Map<string, string>();
  const info = async (file: string, password?: string) => {
    try {
      return { info: await invoke<CertificateInfo>(solution, { action: 'certificateInfo', data: { file, password } }) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  };

  const describe = async () => {
    const files: { file: string; relative: string; source: string; key?: string; info?: CertificateInfo; error?: string; protected: boolean; store?: string }[] = [];
    const seen = new Set<string>();
    if (project) {
      for (const settings of fs.readdirSync(directory).filter(f => /^appsettings(\..+)?\.json$/i.test(f))) {
        const json = parseJson(fs.readFileSync(path.join(directory, settings), 'utf8'));
        for (const entry of kestrelCertificates(json)) {
          if (entry.path) {
            const file = path.resolve(directory, entry.path);
            seen.add(lower(file));
            const result = fs.existsSync(file) ? await info(file, entry.password ?? passwords.get(lower(file))) : { error: l10n.t('The file "{0}" was not found.', file) };
            files.push({ file, relative: path.relative(directory, file), source: settings, key: entry.key, ...result, protected: entry.hasPassword });
          } else {
            files.push({
              file: '', relative: entry.subject ? `${entry.store ?? 'My'}: ${entry.subject}` : entry.key, source: settings, key: entry.key,
              protected: false, store: entry.store ?? 'My'
            });
          }
        }
      }
    }
    for (const file of certificateFiles(directory)) {
      if (seen.has(lower(file))) continue;
      const result = await info(file, passwords.get(lower(file)));
      files.push({ file, relative: path.relative(directory, file), source: '', ...result, protected: !!result.error && /\.(pfx|p12)$/i.test(file) });
    }
    return files;
  };

  return Window.open(key, l10n.t('Certificates: {0}', name), explorer, {
    page: 'certificates',
    strings: {
      title: l10n.t('Certificate Manager: {0}', '{0}'), development: l10n.t('HTTPS development certificate'), project: l10n.t('Project certificates'),
      status: l10n.t('Status'), trusted: l10n.t('Trusted'), untrusted: l10n.t('Not trusted'), missing: l10n.t('Not installed'), unknown: l10n.t('Unknown'),
      refresh: l10n.t('Refresh'), trust: l10n.t('Trust'), clean: l10n.t('Clean'), create: l10n.t('Create'), export: l10n.t('Export...'),
      confirmTrust: l10n.t('Trust the ASP.NET Core HTTPS development certificate?'),
      trustDetail: l10n.t('The certificate is added to the trusted root certificates of your user account (the system may ask for a confirmation).'),
      confirmClean: l10n.t('Remove all the HTTPS development certificates from this machine?'),
      cleanDetail: l10n.t('Applications using https://localhost will fail until a new certificate is created and trusted.'),
      subject: l10n.t('Subject'), issuer: l10n.t('Issuer'), thumbprint: l10n.t('Thumbprint'), validFrom: l10n.t('Valid from'), validTo: l10n.t('Valid to'),
      names: l10n.t('DNS names'), privateKey: l10n.t('Private key'), yes: l10n.t('Yes'), no: l10n.t('No'), expired: l10n.t('Expired'),
      expires: l10n.t('Expires in {0} days', '{0}'), version: l10n.t('Version'), trustLevel: l10n.t('Trust level'), source: l10n.t('Configured in {0} ({1})', '{0}', '{1}'),
      noFiles: l10n.t('No certificate file in the project folder and no Kestrel certificate in appsettings.json.'),
      file: l10n.t('File'), format: l10n.t('Format'), password: l10n.t('Password'), confirmPassword: l10n.t('Confirm password'),
      exportTitle: l10n.t('Export the development certificate'), exportPath: l10n.t('Export to'), browse: l10n.t('Browse...'),
      passwordMismatch: l10n.t('The passwords do not match.'), passwordRequired: l10n.t('A password is required to export a .pfx file.'),
      pathRequired: l10n.t('Choose the export file.'), exported: l10n.t('Certificate exported to {0}', '{0}'),
      pemHint: l10n.t('PEM exports the certificate (.pem) and its private key (.key); without a password the key is not encrypted.'),
      unlock: l10n.t('Open with password...'), unlockTitle: l10n.t('Password of {0}', '{0}'), inspect: l10n.t('Inspect a certificate file...'),
      open: l10n.t('Open'), store: l10n.t('Certificate store: {0}', '{0}'), checking: l10n.t('Checking the development certificate...'),
      development2: l10n.t('ASP.NET Core development certificate'), protectedFile: l10n.t('Password protected'), checkedAt: l10n.t('Checked {0}', '{0}'),
      none: l10n.t('None')
    },
    load: async () => {
      dev ??= await devCertificateStatus(directory);
      return { name, project: !!project, dev, files: await describe() };
    },
    actions: {
      refresh: async () => {
        dev = await devCertificateStatus(directory);
      },
      trust: async () => {
        const result = await runLogged('dotnet', ['dev-certs', 'https', '--trust'], directory, { timeout: 300000 });
        dev = await devCertificateStatus(directory);
        if (result.code !== 0 && dev.status !== 'trusted') throw failure(result, 'dotnet dev-certs');
      },
      clean: async () => {
        const result = await runLogged('dotnet', ['dev-certs', 'https', '--clean'], directory, { timeout: 300000 });
        dev = await devCertificateStatus(directory);
        if (result.code !== 0) throw failure(result, 'dotnet dev-certs');
      },
      create: async () => {
        const result = await runLogged('dotnet', ['dev-certs', 'https'], directory, { timeout: 300000 });
        dev = await devCertificateStatus(directory);
        if (result.code !== 0 && dev.status === 'missing') throw failure(result, 'dotnet dev-certs');
      },
      browseExport: async ({ format }: { format: 'Pfx' | 'Pem' }) =>
        await pickFile(l10n.t('Export the development certificate'), format === 'Pem' ? { PEM: ['pem'] } : { PFX: ['pfx'] }, true,
          path.join(directory, format === 'Pem' ? 'aspnetapp.pem' : 'aspnetapp.pfx')) ?? null,
      export: async ({ file, format, password }: { file: string; format: 'Pfx' | 'Pem'; password?: string }) => {
        if (!file) throw new Error(l10n.t('Choose the export file.'));
        const target = path.resolve(directory, file);
        await exportDevCertificate(directory, target, format === 'Pem' ? 'Pem' : 'Pfx', password || undefined);
        return target;
      },
      unlock: async ({ file, password }: { file: string; password: string }) => {
        const result = await info(file, password);
        if (result.error) throw new Error(result.error);
        passwords.set(lower(file), password);
      },
      inspect: async () => {
        const file = await pickFile(l10n.t('Inspect a certificate file...'), { [l10n.t('Certificates')]: certificateExtensions.map(e => e.slice(1)) });
        if (!file) return null;
        const result = await info(file, passwords.get(lower(file)));
        return { file, ...result };
      },
      open: async ({ file }: { file: string }) => {
        if (/\.(pem|crt|cer)$/i.test(file)) await openFile(file);
      }
    },
    free: ['browseExport', 'inspect', 'open', 'unlock']
  });
}
