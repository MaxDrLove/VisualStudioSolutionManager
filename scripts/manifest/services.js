// Manifest contributions of the "services" feature area (src/features/services.ts): connected services, service references
// (WCF), REST API clients (OpenAPI), Docker and container orchestrator support, user secrets, environments, certificates
// and SDK container publishing. See the api object in scripts/generate-manifest.js.
module.exports = api => {
  const { kind, editable, dotnet } = api;
  const project = `${kind('project')} && ${dotnet} && ${editable}`;

  api.command('connectedServices', 'Connected Services...', '$(plug)');
  api.command('addConnectedService', 'Connected Service...', '$(plug)');
  api.command('addServiceReference', 'Service Reference...', '$(globe)');
  api.command('addRestApiClient', 'REST API Client...', '$(cloud-download)');
  api.command('addDockerSupport', 'Docker Support...', '$(package)');
  api.command('addOrchestratorSupport', 'Container Orchestrator Support...', '$(layers)');
  api.command('manageUserSecrets', 'Manage User Secrets', '$(key)');
  api.command('environments', 'Environments...', '$(symbol-enum)');
  api.command('certificates', 'Certificates...', '$(workspace-trusted)', true);
  api.command('containerSettings', 'Container...', '$(package)');
  api.command('publishContainer', 'Publish Container Image...', '$(cloud-upload)');

  // Add submenu (after the items and references, like Visual Studio's Add > Connected Service / Service Reference...)
  api.menu('drlove.add', 'addConnectedService', project, '3@1');
  api.menu('drlove.add', 'addServiceReference', project, '3@2');
  api.menu('drlove.add', 'addRestApiClient', project, '3@3');
  api.menu('drlove.add', 'addDockerSupport', project, '3@4');
  api.menu('drlove.add', 'addOrchestratorSupport', project, '3@5');
  // Top level, next to Manage NuGet Packages, as in Visual Studio
  api.context('manageUserSecrets', project, '4_manage@2');
  // Project Tools
  api.menu('drlove.projectTools', 'connectedServices', project, '3_services@1');
  api.menu('drlove.projectTools', 'environments', project, '3_services@2');
  api.menu('drlove.projectTools', 'certificates', `${kind('project')} && ${dotnet}`, '3_services@3');
  api.menu('drlove.projectTools', 'containerSettings', project, '3_services@4');
  api.menu('drlove.projectTools', 'publishContainer', `${kind('project')} && ${dotnet}`, '3_services@5');
  api.menu('drlove.projectTools', 'certificates', kind('solution'), '3_services@3');
};
