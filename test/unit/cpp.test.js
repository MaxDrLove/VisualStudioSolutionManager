// C++ source analysis used by the C++ windows (src/core/CppAnalysis.ts): include scanning, precompiled header
// diagnostics, C++20 module units and their graph, filter extension masks.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  scanSource, needsPchInclude, analyzePch, parseModuleUnit, moduleGraph, matchesMasks, sortByMasks
} = require('../../out/core/CppAnalysis');

const directory = path.resolve('/work/App');
const project = path.join(directory, 'App.vcxproj');
const at = name => path.join(directory, name);

test('scanSource finds includes outside comments and the first code line', () => {
  const scan = scanSource('\uFEFF// #include "commented.h"\r\n/* #include <x>\r\n */\r\n#pragma once\r\n#include "pch.h"\r\n#  include <vector>\r\nint x;\r\n#include "late.h"\r\n');
  assert.deepEqual(scan.includes, [
    { line: 5, name: 'pch.h', system: false },
    { line: 6, name: 'vector', system: true },
    { line: 8, name: 'late.h', system: false }
  ]);
  assert.equal(scan.firstCode, 7);
  assert.deepEqual(scan.directives, [{ line: 4, text: '#pragma once' }]);
});

test('needsPchInclude: only when the precompiled header is not the first include', () => {
  assert.equal(needsPchInclude('#include "pch.h"\n#include <vector>\n', 'pch.h'), false);
  assert.equal(needsPchInclude('// header\n#include "../src/PCH.h"\n', 'pch.h'), false);
  assert.equal(needsPchInclude('#include <vector>\n#include "pch.h"\n', 'pch.h'), true);
  assert.equal(needsPchInclude('int main() {}\n', 'pch.h'), true);
  assert.equal(needsPchInclude('/* #include "pch.h" */\nint x;\n', 'pch.h'), true);
});

// Builds the analyzePch input of one configuration from { file: [metadata, text] }.
function pchInput(files, { configurations = ['Debug|x64'], existing = ['pch.h'], projectMode = 'Use' } = {}) {
  const texts = new Map(Object.entries(files).map(([name, [, text]]) => [at(name).toLowerCase(), text]));
  return {
    project,
    configurations: configurations.map(name => ({
      name,
      project: { PrecompiledHeader: projectMode, PrecompiledHeaderFile: 'pch.h' },
      files: Object.entries(files).map(([file, [metadata]]) => ({
        path: at(file),
        metadata: { PrecompiledHeaderFile: 'pch.h', PrecompiledHeaderOutputFile: 'x64\\Debug\\App.pch', ...metadata }
      }))
    })),
    read: file => texts.get(file.toLowerCase()),
    exists: file => existing.some(name => at(name).toLowerCase() === file.toLowerCase())
  };
}
const codes = diagnostics => diagnostics.map(d => `${d.code}:${path.basename(d.file)}:${d.line}`).sort();

test('analyzePch accepts a correct setup', () => {
  const diagnostics = analyzePch(pchInput({
    'pch.cpp': [{ PrecompiledHeader: 'Create' }, '#include "pch.h"\n'],
    'main.cpp': [{ PrecompiledHeader: 'Use' }, '// main\n#include "pch.h"\n#include <cstdio>\nint main() {}\n'],
    'forced.cpp': [{ PrecompiledHeader: 'Use', ForcedIncludeFiles: 'pch.h' }, 'int f() { return 1; }\n'],
    'plain.c': [{ PrecompiledHeader: 'NotUsing' }, 'int g(void) { return 0; }\n']
  }));
  assert.deepEqual(diagnostics, []);
});

test('analyzePch reports missing creator, includes before the header, C files and mismatched headers', () => {
  assert.deepEqual(codes(analyzePch(pchInput({
    'main.cpp': [{ PrecompiledHeader: 'Use' }, '#include "pch.h"\n']
  }))), ['C1083:App.vcxproj:0']);

  const diagnostics = analyzePch(pchInput({
    'pch.cpp': [{ PrecompiledHeader: 'Create' }, '#include "pch.h"\n'],
    'late.cpp': [{ PrecompiledHeader: 'Use' }, '#include <vector>\nint before;\n#include "pch.h"\n'],
    'missing.cpp': [{ PrecompiledHeader: 'Use' }, 'int main() {}\n'],
    'util.c': [{ PrecompiledHeader: 'Use' }, '#include "pch.h"\n'],
    'other.cpp': [{ PrecompiledHeader: 'Use', PrecompiledHeaderFile: 'stdafx.h' }, '#include "stdafx.h"\n'],
    'forced.cpp': [{ PrecompiledHeader: 'Use', ForcedIncludeFiles: 'first.h;pch.h' }, '']
  }, { configurations: ['Debug|x64', 'Release|x64'] }));
  assert.deepEqual(codes(diagnostics), [
    'C1010:missing.cpp:1', 'C1853:util.c:0', 'C2859:other.cpp:0', 'C4627:forced.cpp:0', 'C4627:late.cpp:1', 'PCH004:late.cpp:2'
  ]);
  // Problems of several configurations are merged.
  assert.ok(diagnostics.every(d => d.configurations.join() === 'Debug|x64,Release|x64'));
  assert.equal(diagnostics[0].severity, 'error');
});

test('analyzePch reports several creators of one .pch, a missing header and an unused precompiled header', () => {
  assert.deepEqual(codes(analyzePch(pchInput({
    'pch.cpp': [{ PrecompiledHeader: 'Create' }, '#include "pch.h"\n'],
    'pch2.cpp': [{ PrecompiledHeader: 'Create' }, '#include "pch.h"\n'],
    'main.cpp': [{ PrecompiledHeader: 'Use' }, '#include "pch.h"\n']
  }))), ['PCH002:pch.cpp:0', 'PCH002:pch2.cpp:0']);
  assert.deepEqual(codes(analyzePch(pchInput({
    'pch.cpp': [{ PrecompiledHeader: 'Create' }, '#include "pch.h"\n'],
    'main.cpp': [{ PrecompiledHeader: 'NotUsing' }, 'int main() {}\n']
  }, { existing: [], projectMode: 'NotUsing' }))), ['C1083:pch.cpp:0', 'PCH005:pch.cpp:0']);
  // Excluded files do not count.
  assert.deepEqual(analyzePch(pchInput({
    'main.cpp': [{ PrecompiledHeader: 'Use', ExcludedFromBuild: 'true' }, 'int main() {}\n']
  }, { projectMode: 'NotUsing' })), []);
});

test('parseModuleUnit reads module declarations, partitions and imports', () => {
  const unit = parseModuleUnit([
    'module;', '#include <cstdio>', '// export module commented;', 'export module math.core;',
    'export import :ops;', 'import :detail;', 'import std;', 'import <vector>;', 'import "legacy.h";', 'export import geometry;',
    'module :private;'
  ].join('\r\n'));
  assert.equal(unit.kind, 'interface');
  assert.equal(unit.module, 'math.core');
  assert.equal(unit.line, 4);
  assert.equal(unit.globalFragment, true);
  assert.equal(unit.privateFragment, true);
  assert.deepEqual(unit.imports.map(i => [i.name, i.kind, i.exported, i.line]), [
    [':ops', 'partition', true, 5], [':detail', 'partition', false, 6], ['std', 'module', false, 7],
    ['<vector>', 'header', false, 8], ['"legacy.h"', 'header', false, 9], ['geometry', 'module', true, 10]
  ]);
  assert.equal(parseModuleUnit('export module math:ops;').kind, 'interfacePartition');
  assert.equal(parseModuleUnit('module math:detail;').kind, 'internalPartition');
  assert.equal(parseModuleUnit('module math;\nint f() { return 1; }').kind, 'implementation');
  assert.equal(parseModuleUnit('#include "x.h"\nint main() {}').kind, 'none');
});

const source = (file, text, compileAs) => ({ path: at(file), compileAs, unit: parseModuleUnit(text) });

test('moduleGraph builds dependencies and the build order', () => {
  const graph = moduleGraph([
    source('math.ixx', 'export module math;\nexport import :ops;\nimport :detail;'),
    source('ops.ixx', 'export module math:ops;'),
    source('detail.cpp', 'module math:detail;', 'CompileAsCppModuleInternalPartition'),
    source('math.cpp', 'module math;\nimport geometry;'),
    source('geometry.cppm', 'export module geometry;\nimport std;', 'CompileAsCppModule'),
    source('main.cpp', 'import math;\nimport <vector>;\nint main() {}')
  ], { languageStandard: 'stdcpp20' });
  assert.deepEqual(graph.diagnostics, []);
  assert.deepEqual(graph.modules.map(m => [m.name, path.basename(m.interface), m.partitions.map(p => p.name), m.imports, m.importedBy]), [
    ['geometry', 'geometry.cppm', [], ['std'], ['math']],
    ['math', 'math.ixx', [':ops', ':detail'], ['geometry'], []]
  ]);
  assert.deepEqual(graph.order, ['geometry', 'math']);
  assert.deepEqual(graph.headerUnits, [{ name: '<vector>', files: [at('main.cpp')] }]);
});

test('moduleGraph diagnoses language standard, Compile As, missing interfaces, partitions and cycles', () => {
  const graph = moduleGraph([
    source('a.ixx', 'export module a;\nimport b;'),
    source('b.ixx', 'export module b;\nimport a;'),
    source('c.cppm', 'export module c;'),
    source('c2.ixx', 'export module c;'),
    source('part.ixx', 'export module a:part;'),
    source('orphan.cpp', 'module orphan;'),
    source('main.cpp', 'import missing;\nimport :ops;\nimport std;')
  ], { languageStandard: 'stdcpp17', buildStlModules: 'false' });
  assert.deepEqual(codes(graph.diagnostics), [
    'C2025:c2.ixx:1', 'C2230:orphan.cpp:0', 'C2429:a.ixx:1', 'C7568:a.ixx:0', 'C7612:main.cpp:2',
    'MOD001:c.cppm:1', 'MOD004:main.cpp:3', 'MOD005:main.cpp:1', 'MOD006:a.ixx:1'
  ]);
  // Scan Sources for Module Dependencies lets any extension declare an interface.
  assert.ok(!moduleGraph([source('c.cppm', 'export module c;')], { languageStandard: 'stdcpplatest', scanSourceForModuleDependencies: 'true' })
    .diagnostics.length);
});

test('filter masks and "Sort files by extension masks"', () => {
  assert.equal(matchesMasks('src\\Main.CPP', 'cpp;c;cxx'), true);
  assert.equal(matchesMasks('readme.txt', '*.txt'), true);
  assert.equal(matchesMasks('res1.rc', 'res?.rc'), true);
  assert.equal(matchesMasks('main.cpp', '.h;hpp'), false);
  const filters = [
    { name: 'Source Files', extensions: 'cpp;c' },
    { name: 'Header Files', extensions: 'h;hpp' },
    { name: 'Header Files\\Detail', extensions: 'h' },
    { name: 'Resource Files', extensions: 'rc;ico' }
  ];
  assert.deepEqual(sortByMasks(filters, [
    { path: at('main.cpp'), type: 'ClCompile', filter: null },
    { path: at('app.h'), type: 'ClInclude', filter: 'Source Files' },
    { path: at('detail.h'), type: 'ClInclude', filter: 'Header Files\\Detail' },
    { path: at('util.cpp'), type: 'ClCompile', filter: 'source files' },
    { path: at('notes.md'), type: 'None', filter: 'Resource Files' }
  ]).map(f => [path.basename(f.path), f.filter]), [['main.cpp', 'Source Files'], ['app.h', 'Header Files']]);
});
