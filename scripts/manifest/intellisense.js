// Manifest contributions of C/C++ IntelliSense (src/intellisense.ts): the setting that registers MS Solution Manager as the custom
// configuration provider of the C/C++ extension. See the api object in scripts/generate-manifest.js.
module.exports = api => {
  api.setting('cppIntelliSense', { type: 'boolean', default: true,
    description: 'Provide the IntelliSense configuration of Visual C++ projects (active solution configuration) and CMake folder projects (include paths, defines, language standard, compiler, Windows SDK) to the C/C++ extension (ms-vscode.cpptools). The C/C++ extension asks once per folder whether to use it.' });
};
