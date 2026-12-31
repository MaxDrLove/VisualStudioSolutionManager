// Manifest contributions of the Test Explorer (src/testing.ts): the setting that shows the .NET and C++ tests of the
// open solutions and the CTest tests of the CMake projects in the Testing view. See the api object in
// scripts/generate-manifest.js.
module.exports = api => {
  api.setting('testExplorer', { type: 'string', enum: ['auto', 'on', 'off'], default: 'auto',
    description: 'Show in the Testing view the tests of the .NET test projects of the solutions (MSTest, xUnit, NUnit...), discovered and run with the test platform of the .NET SDK, the tests of their C++ test projects (CppUnitTest, Google Test, Boost.Test), run with the test platform of Visual Studio on Windows, and the CTest tests of the CMake projects, listed and run by ctest; Run and Debug build the projects first, like Visual Studio. auto: .NET tests unless the C# Dev Kit is installed, C++ tests, and CTest tests unless CMake Tools is installed (each has its own Test Explorer); on: always; off: never.' });
};
