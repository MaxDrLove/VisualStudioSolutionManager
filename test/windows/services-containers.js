// Container tools on Lib (console project, net<SDK>.0), without Docker: Add Docker Support (Dockerfile of the template for a
// console project, .dockerignore at the solution root, "Container (Dockerfile)" launch profile, DockerDefaultTargetOS /
// DockerfileContext), Add Container Orchestrator Support (docker-compose.yml + override in Solution Items), the Container
// window (EnableSdkContainerSupport, properties, ContainerPort / ContainerEnvironmentVariable items) and Publish Container
// Image to a tar archive (dotnet publish -t:PublishContainer, no Docker needed).
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ assert, vscode, Window, file, read, project, open, click, change, until, check }) => {
  const libFile = file('Lib', 'Lib.csproj');
  const key = libFile.toLowerCase();
  const original = read('Lib', 'Lib.csproj');
  const solution = read('Demo.slnx');
  const properties = file('Lib', 'Properties');
  const hadProperties = fs.existsSync(properties);
  const hadResult = fs.existsSync(file('Lib', 'result.txt'));
  const images = file('images');
  const major = /<TargetFramework>net(\d+)\.0</.exec(original)[1];
  let window;
  try {
    // Add Docker Support: preview for both target OSes, then OK.
    window = await open('addDockerSupport', `dockerSupport:docker:${key}`, await project('Lib'));
    assert.equal(window.state.os, 'Linux');
    assert.equal(window.state.web, false);
    assert.equal(window.state.dockerfileExists, false);
    assert.equal(window.state.profile, 'Container (Dockerfile)');
    assert.equal(window.state.context, '..');
    assert.match(window.state.dockerfile, new RegExp(`FROM mcr\\.microsoft\\.com/dotnet/runtime:${major}\\.0 AS base\\nUSER \\$APP_UID`));
    assert.ok(window.text.includes('Add Docker Support: Lib'));
    await change(window, 'target-os', 'Windows');
    assert.equal(window.state.os, 'Windows');
    assert.match(window.state.dockerfile, new RegExp(`runtime:${major}\\.0-nanoserver-1809 AS base`));
    await change(window, 'target-os', 'Linux');
    await click(window, 'ok');
    await until(() => !Window.all.has(`dockerSupport:docker:${key}`), 'Docker Support window not closed');
    const dockerfile = read('Lib', 'Dockerfile');
    assert.match(dockerfile, new RegExp(`FROM mcr\\.microsoft\\.com/dotnet/sdk:${major}\\.0 AS build`));
    assert.match(dockerfile, /COPY \["Lib\/Lib\.csproj", "Lib\/"\]/);
    assert.match(dockerfile, /ENTRYPOINT \["dotnet", "Lib\.dll"\]/);
    assert.match(read('.dockerignore'), /\*\*\/bin/);
    let csproj = read('Lib', 'Lib.csproj');
    assert.match(csproj, /<DockerDefaultTargetOS>Linux<\/DockerDefaultTargetOS>/);
    assert.match(csproj, /<DockerfileContext>\.\.<\/DockerfileContext>/);
    const launch = JSON.parse(read('Lib', 'Properties', 'launchSettings.json'));
    assert.deepEqual(launch.profiles['Container (Dockerfile)'], { commandName: 'Docker' });
    assert.ok(Object.keys(launch.profiles).length >= 2, 'project profile kept');

    // Container Orchestrator Support: compose files at the solution root, in Solution Items; the Dockerfile is kept.
    fs.appendFileSync(file('Lib', 'Dockerfile'), '# custom\n');
    window = await open('addOrchestratorSupport', `dockerSupport:compose:${key}`, await project('Lib'));
    assert.equal(window.state.dockerfileExists, true);
    await click(window, 'tab-compose');
    assert.ok(window.text.includes('dockerfile: Lib/Dockerfile'), 'compose preview');
    await click(window, 'ok');
    await until(() => !Window.all.has(`dockerSupport:compose:${key}`), 'Orchestrator window not closed');
    const compose = read('docker-compose.yml');
    assert.match(compose, /^services:\n {2}lib:\n {4}image: \$\{DOCKER_REGISTRY-\}lib\n {4}build:\n {6}context: \.\n {6}dockerfile: Lib\/Dockerfile/);
    assert.match(read('docker-compose.override.yml'), /services:\n {2}lib:/);
    assert.ok(read('Lib', 'Dockerfile').endsWith('# custom\n'), 'existing Dockerfile kept');
    await until(() => /docker-compose\.yml/.test(read('Demo.slnx')), 'compose files not added to Solution Items');
    assert.match(read('Demo.slnx'), /docker-compose\.override\.yml/);

    // Container window: enable SDK container support, image properties, ports and environment variables.
    window = await open('containerSettings', `containers:${key}`, await project('Lib'));
    assert.equal(typeof window.state.docker.available, 'boolean');
    assert.equal(window.state.image, 'lib:1.0.0');
    // Recent SDKs enable it by default for executables: disable it in the grid, then use the banner's Enable button.
    await change(window, 'grid-edit-EnableSdkContainerSupport', 'false');
    assert.match(read('Lib', 'Lib.csproj'), /<EnableSdkContainerSupport>false<\/EnableSdkContainerSupport>/);
    assert.equal(window.state.enabled, false);
    assert.ok(window.text.includes('SDK container support is not enabled for this project'));
    await click(window, 'enable');
    assert.match(read('Lib', 'Lib.csproj'), /<EnableSdkContainerSupport>true<\/EnableSdkContainerSupport>/);
    assert.equal(window.state.enabled, true);
    await change(window, 'grid-edit-ContainerRepository', 'drlove-test');
    await change(window, 'grid-edit-ContainerImageTag', 'v1');
    assert.match(read('Lib', 'Lib.csproj'), /<ContainerRepository>drlove-test<\/ContainerRepository>/);
    assert.equal(window.state.image, 'drlove-test:v1');
    await change(window, 'new-port', '8080');
    await click(window, 'add-port');
    await change(window, 'new-variable-name', 'APP_MODE');
    await change(window, 'new-variable-value', 'test');
    await click(window, 'add-variable');
    csproj = read('Lib', 'Lib.csproj');
    assert.match(csproj, /<ContainerPort Include="8080" Type="tcp" \/>/);
    assert.match(csproj, /<ContainerEnvironmentVariable Include="APP_MODE" Value="test" \/>/);
    await change(window, 'variable-value-APP_MODE', 'prod');
    assert.match(read('Lib', 'Lib.csproj'), /<ContainerEnvironmentVariable Include="APP_MODE" Value="prod" \/>/);
    assert.deepEqual(window.state.ports, [{ include: '8080', type: 'tcp' }]);
    await click(window, 'remove-port-8080');
    assert.doesNotMatch(read('Lib', 'Lib.csproj'), /ContainerPort/);
    await change(window, 'grid-edit-ContainerImageTag', '');
    assert.doesNotMatch(read('Lib', 'Lib.csproj'), /ContainerImageTag/);

    // Publish Container Image opens the same window on its Publish tab; the tar archive needs no Docker.
    await vscode.commands.executeCommand('drlove.publishContainer', await project('Lib'));
    await until(() => window.state.tab === 'publish', 'Publish tab not shown');
    await window.idle();
    check('publishContainer');
    assert.ok(window.text.includes('Tar archive (no Docker needed)'));
    await click(window, 'destination-archive');
    await change(window, 'archive-path', images);
    await window.send({ click: 'start-publish' });
    await until(() => window.errors.length || window.state.publish.running === false && (window.state.publish.code !== null || window.state.publish.error),
      'publish did not finish', 900000);
    await window.idle(600000);
    check('publish');
    const publish = window.state.publish;
    assert.equal(publish.code, 0, publish.log.slice(-30).join('\n'));
    assert.equal(publish.archive, path.join(images, 'drlove-test.tar.gz'));
    assert.ok(fs.statSync(publish.archive).size > 1000000, 'image archive written');
    assert.ok(window.text.includes('The image was published.'));
    assert.ok(publish.log.some(line => /drlove-test/.test(line)), 'publish output streamed');
    const docker = window.state.docker.available ? 'present' : 'absent';
    window.close();
    console.log(`windows: services-containers (Dockerfile, compose, container settings, publish to tar archive; docker ${docker}) verified`);
  } finally {
    fs.writeFileSync(libFile, original);
    fs.writeFileSync(file('Demo.slnx'), solution);
    for (const name of ['.dockerignore', 'docker-compose.yml', 'docker-compose.override.yml']) fs.rmSync(file(name), { force: true });
    fs.rmSync(file('Lib', 'Dockerfile'), { force: true });
    fs.rmSync(images, { recursive: true, force: true });
    if (!hadProperties) fs.rmSync(properties, { recursive: true, force: true });
    if (!hadResult) fs.rmSync(file('Lib', 'result.txt'), { force: true });
  }
};
