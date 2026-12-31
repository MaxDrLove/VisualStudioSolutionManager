// Web site projects (no project file): Add > Existing Web Site... (solution entry of type Website with its
// WebsiteProperties), the folder contents in the tree, New Item (Web Form with its code-behind, Class in App_Code),
// New Folder, Existing Item (copied), Rename, Delete, drag and drop on disk, and the Properties window.
const fs = require('node:fs');
const { dialogs, snapshot, same, drop } = require('./solution-dialogs.cjs');

module.exports = async helpers => {
  const { assert, vscode, explorer, file, read, solution, solutionNode, project, children, child, labelText, open, until } = helpers;
  const restore = snapshot([solution], [file('Site')]);
  const d = dialogs(helpers);
  const names = async node => (await children(node)).map(labelText);
  const site = () => project('Site');
  try {
    fs.mkdirSync(file('Site'));
    fs.writeFileSync(file('Site', 'Default.aspx'), '<%@ Page Language="C#" %>');
    fs.writeFileSync(file('Site', 'web.config'), '<configuration><system.web><compilation targetFramework="4.7.2" /></system.web></configuration>');

    // ===== Add > Existing Web Site... =====
    d.open(/^Open Web Site$/, [file('Site')]);
    const added = await d.run('addExistingWebSite', await solutionNode());
    assert.ok(same(added.replace(/[\\/]+$/, ''), file('Site')), `web site path: ${added}`);
    const text = read('Demo.slnx');
    assert.match(text, /<Project Path="Site[\\/]"[^>]*Type="(Website|\{?E24C65DC-7377-472B-9ABA-BC803B73C61A\}?)"/i, 'web site entry');
    assert.match(text, /<Properties Name="WebsiteProperties"[^>]*>/, 'WebsiteProperties section');
    assert.match(text, /TargetFrameworkMoniker" Value="&quot;\.NETFramework,Version%3Dv4\.7\.2&quot;"|TargetFrameworkMoniker[^>]*4\.7\.2/, 'framework from web.config');
    let node = await site();
    assert.equal(node.kind, 'project');
    assert.ok(node.flags.includes('website'), `flags: ${node.flags}`);
    assert.ok(String(node.description).includes('Web Site'));
    assert.ok((await names(node)).includes('Default.aspx') && (await names(node)).includes('web.config'), 'folder contents shown');
    d.open(/^Open Web Site$/, [file('Site')]);
    await d.fails(/already part of the solution/, 'addExistingWebSite', await solutionNode());

    // ===== New Item: Web Form with its code-behind, Class in App_Code =====
    d.pick(/^Add New Item - Site$/, /^Web Form$/);
    d.input(/^Name$/, 'Home');
    assert.ok(same(await d.run('newWebSiteItem', await site()), file('Site', 'Home.aspx')));
    assert.match(read('Site', 'Home.aspx'), /CodeFile="Home\.aspx\.cs" Inherits="Home"/);
    assert.match(read('Site', 'Home.aspx.cs'), /public partial class Home : Page/);
    d.pick(/^Add New Item - Site$/, /^Class$/);
    d.input(/^Name$/, 'Util');
    assert.ok(same(await d.run('newWebSiteItem', await site()), file('Site', 'App_Code', 'Util.cs')));
    assert.match(read('Site', 'App_Code', 'Util.cs'), /public class Util/);
    d.pick(/^Add New Item - Site$/, /^Web Form$/);
    d.input(/^Name$/, 'Home');
    await d.fails(/already exists/, 'newWebSiteItem', await site());
    node = await site();
    assert.ok((await names(node)).includes('App_Code'), 'new folder shown');

    // ===== New Folder, then Existing Item (copied into it) =====
    d.input(/^New Folder$/, 'Scripts');
    await d.run('newWebSiteFolder', await site());
    assert.ok(fs.statSync(file('Site', 'Scripts')).isDirectory());
    const scripts = await child(await site(), 'Scripts');
    assert.equal(scripts.kind, 'folder');
    assert.ok(scripts.flags.includes('website'), `folder flags: ${scripts.flags}`);
    d.open(/^Add$/, [file('Shared.cs')]);
    assert.equal(await d.run('addWebSiteFile', scripts), 1);
    assert.ok(fs.existsSync(file('Site', 'Scripts', 'Shared.cs')) && fs.existsSync(file('Shared.cs')), 'copied, the original is kept');

    // ===== Rename (F2) and Delete =====
    d.input(/^Rename$/, 'Copied.cs');
    await d.run('rename', await child(await child(await site(), 'Scripts'), 'Shared.cs'));
    assert.ok(fs.existsSync(file('Site', 'Scripts', 'Copied.cs')) && !fs.existsSync(file('Site', 'Scripts', 'Shared.cs')), 'renamed on disk');
    d.confirm(/^Delete "Copied\.cs"\?$/, 'Delete');
    await d.run('delete', await child(await child(await site(), 'Scripts'), 'Copied.cs'));
    assert.ok(!fs.existsSync(file('Site', 'Scripts', 'Copied.cs')), 'deleted');

    // ===== Drag and drop: moved on disk inside the web site =====
    await drop(explorer, [await child(await child(await site(), 'App_Code'), 'Util.cs')], await child(await site(), 'Scripts'));
    d.settle('drop inside the web site');
    assert.ok(fs.existsSync(file('Site', 'Scripts', 'Util.cs')) && !fs.existsSync(file('Site', 'App_Code', 'Util.cs')), 'moved on disk');

    // ===== Properties window: the web site and its WebsiteProperties =====
    const properties = await open('showProperties', 'properties', await site());
    await until(() => properties.state?.name === 'Site' && properties.state.categories.some(c => c.name === 'Web Site'), 'web site properties shown');
    await properties.idle();
    assert.equal(properties.state.type, 'Web Site Properties');
    const rows = properties.state.categories.flatMap(c => c.rows);
    assert.ok(same(rows.find(r => r.key === 'fullPath')?.value, file('Site')), 'full path');
    assert.equal(rows.find(r => r.key === 'type')?.value, 'Web Site');
    assert.equal(rows.find(r => r.key === 'site.UseIISExpress')?.value, 'true');
    assert.match(rows.find(r => r.key === 'site.VWDPort')?.value ?? '', /^\d+$/);
    assert.ok(properties.text.includes('Debug.AspNetCompiler.VirtualPath'), 'website properties rendered');
    void vscode;
  } finally {
    d.restore();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    restore();
    explorer.refresh();
  }
};
