// Manifest contributions of the "services" feature area (src/features/services.ts): connected services, service references
// (WCF), REST API clients (OpenAPI), Docker and container orchestrator support, user secrets, environments, certificates,
// SDK container publishing, publish profiles, Web.config transforms, Endpoints Explorer and .http files.
// See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind, flag, editable, dotnet } = api;
  const project = `${kind('project')} && ${dotnet} && ${editable}`;

  api.command('connectedServices', 'Connected Services...', '$(plug)');
  api.command('addConnectedService', 'Connected Service...', '$(plug)');
  api.command('addServiceReference', 'Service Reference...', '$(globe)');
  api.command('addRestApiClient', 'REST API Client...', '$(cloud-download)');
  api.command('addDockerSupport', 'Docker Support...', '$(package)');
  api.command('addOrchestratorSupport', 'Container Orchestrator Support...', '$(layers)');
  api.command('addAspireOrchestration', '.NET Aspire Orchestrator Support...', '$(server-process)');
  api.command('manageUserSecrets', 'Manage User Secrets', '$(key)');
  api.command('environments', 'Environments...', '$(symbol-enum)');
  api.command('certificates', 'Certificates...', '$(workspace-trusted)', true);
  api.command('containerSettings', 'Container...', '$(package)');
  api.command('publishContainer', 'Publish Container Image...', '$(cloud-upload)');
  api.command('publishProfiles', 'Publish...', '$(export)');
  api.command('addConfigTransforms', 'Add Config Transform');
  api.command('previewTransform', 'Preview Transform', '$(diff)', 'ms.solutionLoaded');

  // Web.config transforms (XDT): Add Config Transform on Web.config, Preview Transform on Web.<Configuration>.config.
  api.context('addConfigTransforms', `${kind('file')} && ${flag('webConfig')} && ${flag('present')} && ${editable}`, '3_add@3');
  api.context('previewTransform', `${kind('file')} && ${flag('configTransform')} && ${flag('present')}`, 'navigation@3');

  // Add submenu (after the items and references, like Visual Studio's Add > Connected Service / Service Reference...)
  api.menu('ms.add', 'addConnectedService', project, '3@1');
  api.menu('ms.add', 'addServiceReference', project, '3@2');
  api.menu('ms.add', 'addRestApiClient', project, '3@3');
  api.menu('ms.add', 'addDockerSupport', project, '3@4');
  api.menu('ms.add', 'addOrchestratorSupport', project, '3@5');
  api.menu('ms.add', 'addAspireOrchestration', `${kind('project')} && ${flag('cs')} && ${api.not('classic')} && ${editable}`, '3@6');
  // Top level, next to Manage NuGet Packages, as in Visual Studio
  api.context('manageUserSecrets', project, '4_manage@2');
  // Publish... (the Publish page of Visual Studio), after Publish in the build group
  api.context('publishProfiles', `${kind('project')} && ${dotnet}`, '1_build@6.5');
  // Project Tools
  api.menu('ms.projectTools', 'connectedServices', project, '3_services@1');
  api.menu('ms.projectTools', 'environments', project, '3_services@2');
  api.menu('ms.projectTools', 'certificates', `${kind('project')} && ${dotnet}`, '3_services@3');
  api.menu('ms.projectTools', 'containerSettings', project, '3_services@4');
  api.menu('ms.projectTools', 'publishContainer', `${kind('project')} && ${dotnet}`, '3_services@5');
  api.menu('ms.projectTools', 'publishProfiles', `${kind('project')} && ${dotnet}`, '3_services@6');
  api.menu('ms.projectTools', 'certificates', kind('solution'), '3_services@3');

  // Endpoints Explorer (View > Other Windows > Endpoints Explorer in Visual Studio) and the requests of .http files.
  const E = 'view == msEndpoints';
  const endpoint = `${E} && viewItem =~ /^endpoint\\b/`;
  api.view({ id: 'msEndpoints', name: 'Endpoints Explorer', when: 'ms.solutionLoaded', visibility: 'collapsed' });
  api.command('endpointsExplorer', 'Endpoints Explorer', '$(globe)', 'ms.solutionLoaded');
  api.command('refreshEndpoints', 'Refresh Endpoints', '$(refresh)');
  api.command('openEndpoint', 'Open in Editor', '$(go-to-file)');
  api.command('generateRequest', 'Generate Request', '$(add)');
  api.command('sendHttpRequest', 'Send Request', '$(send)', 'editorLangId == http');
  api.command('selectHttpEnvironment', 'Select HTTP Environment...', '$(server-environment)', 'editorLangId == http');
  api.viewTitle({ command: 'ms.refreshEndpoints', when: E, group: 'navigation@1' });
  api.item({ command: 'ms.generateRequest', when: endpoint, group: 'inline@1' });
  api.item({ command: 'ms.generateRequest', when: endpoint, group: '1_request@1' });
  api.item({ command: 'ms.openEndpoint', when: endpoint, group: '2_nav@1' });
  api.editorMenu('editor/context', { command: 'ms.sendHttpRequest', when: 'editorLangId == http && !ms.restClient', group: 'navigation@1' });
  api.editorMenu('editor/context', { command: 'ms.selectHttpEnvironment', when: 'editorLangId == http && !ms.restClient', group: 'navigation@2' });
  api.language({ id: 'http', aliases: ['HTTP', 'http'], extensions: ['.http', '.rest'], configuration: './media/http-language.json' });
  api.activation('onLanguage:http');
};
