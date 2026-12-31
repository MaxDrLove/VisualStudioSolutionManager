// Application manifests (app.manifest, *.manifest): reads and edits the settings of Visual Studio's manifest
// template (requested execution level, supported OS, DPI awareness, long paths, UTF-8 code page, segment heap,
// Common Controls v6) through XmlEdit, so the rest of the XML (comments, other elements) is kept.
// No vscode import: unit tested.
import { XmlDocument, XmlElement, localName } from './XmlEdit';

export const supportedOs: { id: string; label: string }[] = [
  { id: 'e2011457-1546-43c5-a5fe-008deee3d3f0', label: 'Windows Vista' },
  { id: '35138b9a-5d96-4fbd-8e2d-a2440225f93a', label: 'Windows 7' },
  { id: '4a2f28e3-53b9-4441-ba9c-d69d4a4a6e38', label: 'Windows 8' },
  { id: '1f676c76-80e1-4239-95bb-83d0f6d0da78', label: 'Windows 8.1' },
  { id: '8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a', label: 'Windows 10 / Windows 11' }
];

export const executionLevels = ['asInvoker', 'highestAvailable', 'requireAdministrator'];
export const dpiModes = ['', 'unaware', 'system', 'PerMonitor', 'PerMonitorV2'];

const ns = {
  asmV1: 'urn:schemas-microsoft-com:asm.v1',
  asmV3: 'urn:schemas-microsoft-com:asm.v3',
  compatibility: 'urn:schemas-microsoft-com:compatibility.v1',
  ws2005: 'http://schemas.microsoft.com/SMI/2005/WindowsSettings',
  ws2016: 'http://schemas.microsoft.com/SMI/2016/WindowsSettings',
  ws2019: 'http://schemas.microsoft.com/SMI/2019/WindowsSettings',
  ws2020: 'http://schemas.microsoft.com/SMI/2020/WindowsSettings'
};

export interface ManifestSettings {
  identity?: { name: string; version: string; type: string; processorArchitecture: string };
  executionLevel: string;
  uiAccess: boolean;
  /** Supported OS ids that are present and not commented out. */
  supportedOs: string[];
  dpi: string;
  longPathAware: boolean;
  utf8: boolean;
  segmentHeap: boolean;
  commonControls: boolean;
}

/** Walks the elements of the manifest, whatever their prefix (asmv3:application, application...). */
function all(root: XmlElement): XmlElement[] {
  const result: XmlElement[] = [];
  const visit = (element: XmlElement) => {
    result.push(element);
    for (const child of element.children) if (child.kind === 'element') visit(child);
  };
  visit(root);
  return result;
}

const named = (root: XmlElement, name: string) => all(root).filter(e => localName(e.name) === name);

const commonControlsIdentity = (element: XmlElement) => localName(element.name) === 'assemblyIdentity'
  && XmlDocument.attribute(element, 'name')?.toLowerCase() === 'microsoft.windows.common-controls';

export function readManifest(text: string): ManifestSettings {
  const document = new XmlDocument(text);
  const root = document.root;
  const identity = XmlDocument.elements(root, 'assemblyIdentity')[0];
  const level = named(root, 'requestedExecutionLevel')[0];
  const dpiAware = XmlDocument.textOf(named(root, 'dpiAware')[0]).trim().toLowerCase();
  const dpiAwareness = XmlDocument.textOf(named(root, 'dpiAwareness')[0]).trim();
  let dpi = '';
  const first = dpiAwareness.split(',')[0].trim().toLowerCase();
  if (first) dpi = first === 'permonitorv2' ? 'PerMonitorV2' : first === 'permonitor' ? 'PerMonitor' : first === 'system' ? 'system' : first === 'unaware' ? 'unaware' : '';
  else if (dpiAware) dpi = dpiAware === 'true' ? 'system' : dpiAware.startsWith('true/pm') || dpiAware === 'per monitor' ? 'PerMonitor' : 'unaware';
  return {
    identity: identity ? {
      name: XmlDocument.attribute(identity, 'name') ?? '', version: XmlDocument.attribute(identity, 'version') ?? '',
      type: XmlDocument.attribute(identity, 'type') ?? '', processorArchitecture: XmlDocument.attribute(identity, 'processorArchitecture') ?? ''
    } : undefined,
    executionLevel: XmlDocument.attribute(level, 'level') ?? '',
    uiAccess: XmlDocument.attribute(level, 'uiAccess')?.toLowerCase() === 'true',
    supportedOs: named(root, 'supportedOS').map(e => (XmlDocument.attribute(e, 'Id') ?? '').replace(/[{}]/g, '').toLowerCase()),
    dpi,
    longPathAware: XmlDocument.textOf(named(root, 'longPathAware')[0]).trim().toLowerCase() === 'true',
    utf8: XmlDocument.textOf(named(root, 'activeCodePage')[0]).trim().toLowerCase() === 'utf-8',
    segmentHeap: XmlDocument.textOf(named(root, 'heapType')[0]).trim().toLowerCase() === 'segmentheap',
    commonControls: all(root).some(commonControlsIdentity)
  };
}

export type ManifestChange =
  | { setting: 'identity'; name: string; version: string }
  | { setting: 'executionLevel'; value: string }
  | { setting: 'uiAccess'; value: boolean }
  | { setting: 'supportedOs'; id: string; value: boolean }
  | { setting: 'dpi'; value: string }
  | { setting: 'longPathAware' | 'utf8' | 'segmentHeap' | 'commonControls'; value: boolean };

const prefixOf = (name: string) => name.includes(':') ? name.slice(0, name.indexOf(':') + 1) : '';

/** Element that holds `name` in its children, created when missing (`create` gives the markup of the new element). */
function ensure(document: XmlDocument, parentPath: () => XmlElement | undefined, find: (e: XmlElement) => boolean,
  markup: (indent: string, unit: string, eol: string) => string): XmlElement {
  const parent = parentPath()!;
  const existing = parent.children.find((c): c is XmlElement => c.kind === 'element' && find(c));
  if (existing) return existing;
  document.insert(parent, markup);
  return parentPath()!.children.find((c): c is XmlElement => c.kind === 'element' && find(c))!;
}

function trustInfo(document: XmlDocument): XmlElement {
  const level = named(document.root, 'requestedExecutionLevel')[0];
  if (level) return level;
  ensure(document, () => document.root, e => localName(e.name) === 'trustInfo',
    (indent, unit, eol) => `<trustInfo xmlns="urn:schemas-microsoft-com:asm.v2">${eol}${indent}${unit}<security>${eol}${indent}${unit}${unit}`
      + `<requestedPrivileges xmlns="${ns.asmV3}">${eol}${indent}${unit}${unit}${unit}<requestedExecutionLevel level="asInvoker" uiAccess="false" />`
      + `${eol}${indent}${unit}${unit}</requestedPrivileges>${eol}${indent}${unit}</security>${eol}${indent}</trustInfo>`);
  ensure(document, () => named(document.root, 'trustInfo')[0], e => localName(e.name) === 'security', () => '<security></security>');
  ensure(document, () => named(document.root, 'security')[0], e => localName(e.name) === 'requestedPrivileges',
    () => `<requestedPrivileges xmlns="${ns.asmV3}"></requestedPrivileges>`);
  return ensure(document, () => named(document.root, 'requestedPrivileges')[0], e => localName(e.name) === 'requestedExecutionLevel',
    () => '<requestedExecutionLevel level="asInvoker" uiAccess="false" />');
}

/** The <windowsSettings> element of <application>, created when missing. */
function windowsSettings(document: XmlDocument): () => XmlElement {
  const application = () => XmlDocument.elements(document.root).find(e => localName(e.name) === 'application');
  if (!application()) {
    const prefix = document.root.attributes.some(a => a.name === 'xmlns:asmv3') ? 'asmv3:' : '';
    const xmlns = prefix ? '' : ` xmlns="${ns.asmV3}"`;
    document.insert(document.root, (indent, unit, eol) => `<${prefix}application${xmlns}>${eol}${indent}${unit}<${prefix}windowsSettings>`
      + `${eol}${indent}${unit}</${prefix}windowsSettings>${eol}${indent}</${prefix}application>`);
  }
  const settings = () => named(application()!, 'windowsSettings')[0];
  if (!settings()) {
    const prefix = prefixOf(application()!.name);
    document.insert(application()!, () => `<${prefix}windowsSettings></${prefix}windowsSettings>`);
  }
  return settings;
}

/** Sets the text of a windowsSettings element (in its SMI namespace); undefined removes it. */
function setWindowsSetting(document: XmlDocument, name: string, namespace: string, value: string | undefined): void {
  const existing = named(document.root, name)[0];
  if (value === undefined) {
    if (existing) document.remove(existing);
    return;
  }
  if (existing) {
    document.setText(existing, value);
    return;
  }
  const settings = windowsSettings(document);
  document.insert(settings(), () => `<${name} xmlns="${namespace}">${value}</${name}>`);
}

function compatibility(document: XmlDocument): XmlElement {
  const find = () => XmlDocument.elements(document.root).find(e => localName(e.name) === 'compatibility');
  if (!find()) {
    document.insert(document.root, (indent, unit, eol) => `<compatibility xmlns="${ns.compatibility}">${eol}${indent}${unit}<application>`
      + `${eol}${indent}${unit}</application>${eol}${indent}</compatibility>`);
  }
  const application = () => XmlDocument.elements(find()!).find(e => localName(e.name) === 'application');
  if (!application()) document.insert(find()!, () => '<application></application>');
  return application()!;
}

/** Comments in <compatibility><application> that hold a supportedOS element (the template comments them out). */
function commentedOs(document: XmlDocument, id: string) {
  const result = [];
  for (const element of all(document.root)) {
    for (const child of element.children) {
      if (child.kind === 'comment' && new RegExp(`<supportedOS\\s+Id="\\{${id}\\}"\\s*/>`, 'i').test(child.content)) result.push(child);
    }
  }
  return result;
}

export function editManifest(text: string, change: ManifestChange): string {
  const document = new XmlDocument(text);
  switch (change.setting) {
    case 'identity': {
      const identity = XmlDocument.elements(document.root, 'assemblyIdentity')[0];
      if (!/^\d+(\.\d+){3}$/.test(change.version)) throw new Error(`"${change.version}" is not a valid version (four numbers, e.g. 1.0.0.0).`);
      if (!change.name.trim()) throw new Error('The name is empty.');
      if (identity) {
        document.setAttribute(identity, 'version', change.version);
        document.setAttribute(XmlDocument.elements(document.root, 'assemblyIdentity')[0], 'name', change.name.trim());
      } else {
        const first = document.root.children.find(c => c.kind === 'element' || c.kind === 'comment');
        document.insert(document.root, () => `<assemblyIdentity version="${change.version}" name="${change.name.trim()}" />`, first ? { before: first } : {});
      }
      break;
    }
    case 'executionLevel': {
      if (!executionLevels.includes(change.value)) throw new Error(`Unknown execution level ${change.value}.`);
      document.setAttribute(trustInfo(document), 'level', change.value);
      break;
    }
    case 'uiAccess':
      document.setAttribute(trustInfo(document), 'uiAccess', change.value ? 'true' : 'false');
      break;
    case 'supportedOs': {
      const id = change.id.toLowerCase();
      if (!supportedOs.some(os => os.id === id)) throw new Error(`Unknown operating system id ${change.id}.`);
      const existing = named(document.root, 'supportedOS').find(e => (XmlDocument.attribute(e, 'Id') ?? '').replace(/[{}]/g, '').toLowerCase() === id);
      if (change.value && !existing) {
        const comment = commentedOs(document, id)[0];
        if (comment) {
          // Uncomment the template line, keeping its label comment if it is on the same line.
          const inner = /<supportedOS\s+Id="\{[^}]+\}"\s*\/>/i.exec(comment.content)![0];
          document.replaceNode(comment, inner);
        } else {
          const application = compatibility(document);
          const label = supportedOs.find(os => os.id === id)!.label;
          document.insert(application, () => `<!-- ${label} -->`);
          document.insert(compatibility(document), () => `<supportedOS Id="{${id}}" />`);
        }
      } else if (!change.value && existing) {
        document.replaceNode(existing, `<!--${document.source(existing)}-->`);
      }
      break;
    }
    case 'dpi': {
      if (!dpiModes.includes(change.value)) throw new Error(`Unknown DPI awareness ${change.value}.`);
      const aware: Record<string, string | undefined> = { '': undefined, unaware: 'false', system: 'true', PerMonitor: 'true/pm', PerMonitorV2: 'true/pm' };
      const awareness: Record<string, string | undefined> = {
        '': undefined, unaware: 'unaware', system: 'system', PerMonitor: 'PerMonitor', PerMonitorV2: 'PerMonitorV2, PerMonitor'
      };
      setWindowsSetting(document, 'dpiAware', ns.ws2005, aware[change.value]);
      setWindowsSetting(document, 'dpiAwareness', ns.ws2016, awareness[change.value]);
      break;
    }
    case 'longPathAware':
      setWindowsSetting(document, 'longPathAware', ns.ws2016, change.value ? 'true' : undefined);
      break;
    case 'utf8':
      setWindowsSetting(document, 'activeCodePage', ns.ws2019, change.value ? 'UTF-8' : undefined);
      break;
    case 'segmentHeap':
      setWindowsSetting(document, 'heapType', ns.ws2020, change.value ? 'SegmentHeap' : undefined);
      break;
    case 'commonControls': {
      const identity = all(document.root).find(commonControlsIdentity);
      const dependency = identity?.parent?.parent;
      if (change.value && !identity) {
        const commented = all(document.root).flatMap(e => e.children)
          .find(c => c.kind === 'comment' && /<dependency>[\s\S]*Microsoft\.Windows\.Common-Controls[\s\S]*<\/dependency>/i.test(c.content));
        if (commented?.kind === 'comment') {
          document.replaceNode(commented, commented.content.trim());
          break;
        }
        document.insert(document.root, (indent, unit, eol) => `<dependency>${eol}${indent}${unit}<dependentAssembly>${eol}${indent}${unit}${unit}`
          + `<assemblyIdentity${eol}${indent}${unit}${unit}${unit}type="win32"${eol}${indent}${unit}${unit}${unit}name="Microsoft.Windows.Common-Controls"`
          + `${eol}${indent}${unit}${unit}${unit}version="6.0.0.0"${eol}${indent}${unit}${unit}${unit}processorArchitecture="*"`
          + `${eol}${indent}${unit}${unit}${unit}publicKeyToken="6595b64144ccf1df"${eol}${indent}${unit}${unit}${unit}language="*"${eol}${indent}${unit}${unit}${unit}/>`
          + `${eol}${indent}${unit}</dependentAssembly>${eol}${indent}</dependency>`);
      } else if (!change.value && identity && dependency && localName(dependency.name) === 'dependency') {
        // Comment the dependency out (like the template), rather than deleting it.
        document.replaceNode(dependency, `<!--${document.source(dependency)}-->`);
      }
      break;
    }
  }
  return document.text;
}

/**
 * New app.manifest, like VS "Application Manifest File": everything optional is commented out, so the defaults
 * are those of a project without manifest (asInvoker, no supported OS, DPI unaware). `withIdentity` is false for C++
 * projects, whose linker generates the identity and trust info parts.
 */
export function newManifest(name: string, withIdentity = true): string {
  const eol = '\r\n';
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<assembly manifestVersion="1.0" xmlns="urn:schemas-microsoft-com:asm.v1">',
    ...withIdentity ? [
      `  <assemblyIdentity version="1.0.0.0" name="${name}.app"/>`,
      '  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v2">',
      '    <security>',
      '      <requestedPrivileges xmlns="urn:schemas-microsoft-com:asm.v3">',
      '        <!-- Execution level requested from User Account Control: asInvoker, requireAdministrator or highestAvailable.',
      '             requireAdministrator and highestAvailable disable file and registry virtualization. -->',
      '        <requestedExecutionLevel level="asInvoker" uiAccess="false" />',
      '      </requestedPrivileges>',
      '    </security>',
      '  </trustInfo>',
      ''
    ] : [],
    '  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">',
    '    <application>',
    '      <!-- Windows versions the application was tested with: uncomment them to opt in to their behavior. -->',
    '',
    '      <!-- Windows Vista -->',
    '      <!--<supportedOS Id="{e2011457-1546-43c5-a5fe-008deee3d3f0}" />-->',
    '',
    '      <!-- Windows 7 -->',
    '      <!--<supportedOS Id="{35138b9a-5d96-4fbd-8e2d-a2440225f93a}" />-->',
    '',
    '      <!-- Windows 8 -->',
    '      <!--<supportedOS Id="{4a2f28e3-53b9-4441-ba9c-d69d4a4a6e38}" />-->',
    '',
    '      <!-- Windows 8.1 -->',
    '      <!--<supportedOS Id="{1f676c76-80e1-4239-95bb-83d0f6d0da78}" />-->',
    '',
    '      <!-- Windows 10 and Windows 11 -->',
    '      <!--<supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}" />-->',
    '',
    '    </application>',
    '  </compatibility>',
    '',
    '  <!-- DPI awareness, long paths and other Windows settings (see the manifest designer) -->',
    '  <!--',
    '  <application xmlns="urn:schemas-microsoft-com:asm.v3">',
    '    <windowsSettings>',
    '      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true</dpiAware>',
    '      <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>',
    '    </windowsSettings>',
    '  </application>',
    '  -->',
    '',
    '  <!-- Common Controls version 6 (visual styles for dialogs and message boxes) -->',
    '  <!--',
    '  <dependency>',
    '    <dependentAssembly>',
    '      <assemblyIdentity',
    '          type="win32"',
    '          name="Microsoft.Windows.Common-Controls"',
    '          version="6.0.0.0"',
    '          processorArchitecture="*"',
    '          publicKeyToken="6595b64144ccf1df"',
    '          language="*"',
    '        />',
    '    </dependentAssembly>',
    '  </dependency>',
    '  -->',
    '',
    '</assembly>',
    ''
  ];
  return lines.join(eol);
}
