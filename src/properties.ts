// Property definitions shared by the property pages (quick picks and windows): the Visual Studio pages of .NET and
// C++ projects, the Build Action choices and the Copy to Output Directory labels.
import { l10n } from './core/l10n';

const bool = ['true', 'false'];

/** One entry of the project property pages, grouped by page like Visual Studio. */
export interface PropertyDefinition {
  /** Property page name (Visual Studio wording). */
  group: string;
  /** MSBuild property name, or item definition metadata name when `kind` is set. */
  name: string;
  label: string;
  /** Suggested values; the user can still type any other value. */
  values?: string[];
  /** Item definition group (C++ tools: compiler, linker, librarian) that holds the metadata. */
  kind?: 'ClCompile' | 'Link' | 'Lib';
  /** Written without a configuration condition, whatever the selected configuration. */
  global?: boolean;
}

export const dotnetProperties: PropertyDefinition[] = [
  { group: l10n.t('Application'), name: 'AssemblyName', label: l10n.t('Assembly name'), global: true },
  { group: l10n.t('Application'), name: 'RootNamespace', label: l10n.t('Default namespace'), global: true },
  { group: l10n.t('Application'), name: 'OutputType', label: l10n.t('Output type'), values: ['Exe', 'WinExe', 'Library'], global: true },
  { group: l10n.t('Application'), name: 'TargetFramework', label: l10n.t('Target framework'), global: true,
    values: ['net11.0', 'net10.0', 'net9.0', 'net8.0', 'net10.0-windows', 'net8.0-windows', 'netstandard2.1', 'netstandard2.0', 'net481', 'net48', 'net472'] },
  { group: l10n.t('Application'), name: 'TargetFrameworks', label: l10n.t('Target frameworks (multi-targeting)'), global: true },
  { group: l10n.t('Application'), name: 'StartupObject', label: l10n.t('Startup object') },
  { group: l10n.t('Application'), name: 'ApplicationIcon', label: l10n.t('Icon') },
  { group: l10n.t('Application'), name: 'Nullable', label: l10n.t('Nullable'), values: ['enable', 'disable', 'warnings', 'annotations'] },
  { group: l10n.t('Application'), name: 'ImplicitUsings', label: l10n.t('Implicit global usings'), values: ['enable', 'disable'] },
  { group: l10n.t('Application'), name: 'LangVersion', label: l10n.t('Language version'), values: ['default', 'latest', 'latestMajor', 'preview', '14.0', '13.0', '12.0'] },
  { group: l10n.t('Application'), name: 'UseWindowsForms', label: l10n.t('Windows Forms'), values: bool },
  { group: l10n.t('Application'), name: 'UseWPF', label: l10n.t('WPF'), values: bool },
  { group: l10n.t('Build'), name: 'DefineConstants', label: l10n.t('Conditional compilation symbols') },
  { group: l10n.t('Build'), name: 'PlatformTarget', label: l10n.t('Platform target'), values: ['AnyCPU', 'x86', 'x64', 'ARM64'] },
  { group: l10n.t('Build'), name: 'Optimize', label: l10n.t('Optimize code'), values: bool },
  { group: l10n.t('Build'), name: 'DebugType', label: l10n.t('Debug symbols'), values: ['portable', 'embedded', 'full', 'pdbonly', 'none'] },
  { group: l10n.t('Build'), name: 'AllowUnsafeBlocks', label: l10n.t('Allow unsafe code'), values: bool },
  { group: l10n.t('Build'), name: 'WarningLevel', label: l10n.t('Warning level'), values: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9999'] },
  { group: l10n.t('Build'), name: 'TreatWarningsAsErrors', label: l10n.t('Treat warnings as errors'), values: bool },
  { group: l10n.t('Build'), name: 'NoWarn', label: l10n.t('Suppress specific warnings') },
  { group: l10n.t('Build'), name: 'OutputPath', label: l10n.t('Output path') },
  { group: l10n.t('Build'), name: 'GenerateDocumentationFile', label: l10n.t('XML documentation file'), values: bool },
  { group: l10n.t('Build'), name: 'Deterministic', label: l10n.t('Deterministic'), values: bool },
  { group: l10n.t('Build'), name: 'InvariantGlobalization', label: l10n.t('Invariant globalization'), values: bool },
  { group: l10n.t('Code Analysis'), name: 'EnableNETAnalyzers', label: l10n.t('Enable .NET analyzers'), values: bool },
  { group: l10n.t('Code Analysis'), name: 'AnalysisLevel', label: l10n.t('Analysis level'), values: ['latest', 'latest-recommended', 'latest-all', 'latest-minimum', 'preview', 'none'] },
  { group: l10n.t('Package'), name: 'PackageId', label: l10n.t('Package ID'), global: true },
  { group: l10n.t('Package'), name: 'Version', label: l10n.t('Version'), global: true },
  { group: l10n.t('Package'), name: 'Authors', label: l10n.t('Authors'), global: true },
  { group: l10n.t('Package'), name: 'Company', label: l10n.t('Company'), global: true },
  { group: l10n.t('Package'), name: 'Product', label: l10n.t('Product'), global: true },
  { group: l10n.t('Package'), name: 'Description', label: l10n.t('Description'), global: true },
  { group: l10n.t('Package'), name: 'Copyright', label: l10n.t('Copyright'), global: true },
  { group: l10n.t('Package'), name: 'PackageLicenseExpression', label: l10n.t('License expression (SPDX)'), global: true },
  { group: l10n.t('Package'), name: 'RepositoryUrl', label: l10n.t('Repository URL'), global: true },
  { group: l10n.t('Package'), name: 'PackageTags', label: l10n.t('Tags'), global: true },
  { group: l10n.t('Package'), name: 'IsPackable', label: l10n.t('Packable'), values: bool, global: true },
  { group: l10n.t('Package'), name: 'GeneratePackageOnBuild', label: l10n.t('Generate NuGet package on build'), values: bool },
  { group: l10n.t('Publish'), name: 'RuntimeIdentifier', label: l10n.t('Target runtime'),
    values: ['win-x64', 'win-x86', 'win-arm64', 'linux-x64', 'linux-arm64', 'osx-x64', 'osx-arm64'] },
  { group: l10n.t('Publish'), name: 'SelfContained', label: l10n.t('Self-contained'), values: bool },
  { group: l10n.t('Publish'), name: 'PublishSingleFile', label: l10n.t('Produce single file'), values: bool },
  { group: l10n.t('Publish'), name: 'PublishTrimmed', label: l10n.t('Trim unused code'), values: bool },
  { group: l10n.t('Publish'), name: 'PublishReadyToRun', label: l10n.t('ReadyToRun'), values: bool },
  { group: l10n.t('Publish'), name: 'PublishAot', label: l10n.t('Publish native AOT'), values: bool },
  { group: l10n.t('Signing'), name: 'SignAssembly', label: l10n.t('Sign the assembly'), values: bool, global: true },
  { group: l10n.t('Signing'), name: 'AssemblyOriginatorKeyFile', label: l10n.t('Strong name key file'), global: true }
];

export const cppProperties: PropertyDefinition[] = [
  { group: l10n.t('General'), name: 'ConfigurationType', label: l10n.t('Configuration Type'), values: ['Application', 'DynamicLibrary', 'StaticLibrary', 'Makefile', 'Utility'] },
  { group: l10n.t('General'), name: 'PlatformToolset', label: l10n.t('Platform Toolset'), values: ['v145', 'v143', 'v142', 'v141', 'ClangCL'] },
  { group: l10n.t('General'), name: 'WindowsTargetPlatformVersion', label: l10n.t('Windows SDK Version'), values: ['10.0'], global: true },
  { group: l10n.t('General'), name: 'CharacterSet', label: l10n.t('Character Set'), values: ['Unicode', 'MultiByte', 'NotSet'] },
  { group: l10n.t('General'), name: 'UseDebugLibraries', label: l10n.t('Use Debug Libraries'), values: bool },
  { group: l10n.t('General'), name: 'WholeProgramOptimization', label: l10n.t('Whole Program Optimization'), values: bool },
  { group: l10n.t('General'), name: 'OutDir', label: l10n.t('Output Directory') },
  { group: l10n.t('General'), name: 'IntDir', label: l10n.t('Intermediate Directory') },
  { group: l10n.t('General'), name: 'TargetName', label: l10n.t('Target Name') },
  { group: l10n.t('General'), name: 'TargetExt', label: l10n.t('Target File Extension') },
  { group: l10n.t('General'), name: 'LinkIncremental', label: l10n.t('Enable Incremental Linking'), values: bool },
  { group: l10n.t('General'), name: 'EnableASAN', label: l10n.t('Enable Address Sanitizer'), values: bool },
  { group: l10n.t('Debugging'), name: 'LocalDebuggerCommand', label: l10n.t('Command') },
  { group: l10n.t('Debugging'), name: 'LocalDebuggerCommandArguments', label: l10n.t('Command Arguments') },
  { group: l10n.t('Debugging'), name: 'LocalDebuggerWorkingDirectory', label: l10n.t('Working Directory') },
  { group: l10n.t('Debugging'), name: 'LocalDebuggerEnvironment', label: l10n.t('Environment') },
  { group: l10n.t('VC++ Directories'), name: 'IncludePath', label: l10n.t('Include Directories') },
  { group: l10n.t('VC++ Directories'), name: 'ExternalIncludePath', label: l10n.t('External Include Directories') },
  { group: l10n.t('VC++ Directories'), name: 'LibraryPath', label: l10n.t('Library Directories') },
  { group: 'vcpkg', name: 'VcpkgEnableManifest', label: l10n.t('Use Vcpkg Manifest'), values: bool },
  { group: 'vcpkg', name: 'VcpkgTriplet', label: l10n.t('Triplet'), values: ['x64-windows', 'x86-windows', 'arm64-windows', 'x64-windows-static', 'x86-windows-static'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'AdditionalIncludeDirectories', label: l10n.t('Additional Include Directories') },
  { group: 'C/C++', kind: 'ClCompile', name: 'PreprocessorDefinitions', label: l10n.t('Preprocessor Definitions') },
  { group: 'C/C++', kind: 'ClCompile', name: 'LanguageStandard', label: l10n.t('C++ Language Standard'), values: ['stdcpp14', 'stdcpp17', 'stdcpp20', 'stdcpplatest'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'LanguageStandard_C', label: l10n.t('C Language Standard'), values: ['stdc11', 'stdc17', 'stdclatest'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'WarningLevel', label: l10n.t('Warning Level'),
    values: ['TurnOffAllWarnings', 'Level1', 'Level2', 'Level3', 'Level4', 'EnableAllWarnings'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'TreatWarningAsError', label: l10n.t('Treat Warnings As Errors'), values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'SDLCheck', label: l10n.t('SDL checks'), values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'ConformanceMode', label: l10n.t('Conformance mode'), values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'Optimization', label: l10n.t('Optimization'), values: ['Disabled', 'MinSpace', 'MaxSpeed', 'Full'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'RuntimeLibrary', label: l10n.t('Runtime Library'),
    values: ['MultiThreaded', 'MultiThreadedDebug', 'MultiThreadedDLL', 'MultiThreadedDebugDLL'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'PrecompiledHeader', label: l10n.t('Precompiled Header'), values: ['NotUsing', 'Use', 'Create'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'PrecompiledHeaderFile', label: l10n.t('Precompiled Header File') },
  { group: 'C/C++', kind: 'ClCompile', name: 'MultiProcessorCompilation', label: l10n.t('Multi-processor Compilation'), values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'DebugInformationFormat', label: l10n.t('Debug Information Format'),
    values: ['None', 'OldStyle', 'ProgramDatabase', 'EditAndContinue'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'FunctionLevelLinking', label: l10n.t('Enable Function-Level Linking'), values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'IntrinsicFunctions', label: l10n.t('Enable Intrinsic Functions'), values: bool },
  { group: 'C/C++', kind: 'ClCompile', name: 'CompileAs', label: l10n.t('Compile As'),
    values: ['Default', 'CompileAsC', 'CompileAsCpp', 'CompileAsCppModule', 'CompileAsCppModuleInternalPartition', 'CompileAsHeaderUnit'] },
  { group: 'C/C++', kind: 'ClCompile', name: 'ForcedIncludeFiles', label: l10n.t('Forced Include File') },
  { group: 'C/C++', kind: 'ClCompile', name: 'AdditionalOptions', label: l10n.t('Additional Options') },
  { group: l10n.t('Linker'), kind: 'Link', name: 'SubSystem', label: l10n.t('SubSystem'), values: ['Console', 'Windows', 'Native'] },
  { group: l10n.t('Linker'), kind: 'Link', name: 'AdditionalDependencies', label: l10n.t('Additional Dependencies') },
  { group: l10n.t('Linker'), kind: 'Link', name: 'AdditionalLibraryDirectories', label: l10n.t('Additional Library Directories') },
  { group: l10n.t('Linker'), kind: 'Link', name: 'GenerateDebugInformation', label: l10n.t('Generate Debug Info'),
    values: ['true', 'false', 'DebugFastLink', 'DebugFull'] },
  { group: l10n.t('Linker'), kind: 'Link', name: 'EnableCOMDATFolding', label: l10n.t('Enable COMDAT Folding'), values: bool },
  { group: l10n.t('Linker'), kind: 'Link', name: 'OptimizeReferences', label: l10n.t('Optimize References'), values: bool },
  { group: l10n.t('Linker'), kind: 'Link', name: 'AdditionalOptions', label: l10n.t('Additional Options') },
  { group: l10n.t('Librarian'), kind: 'Lib', name: 'AdditionalDependencies', label: l10n.t('Additional Dependencies') },
  { group: l10n.t('Librarian'), kind: 'Lib', name: 'AdditionalLibraryDirectories', label: l10n.t('Additional Library Directories') },
  { group: l10n.t('Librarian'), kind: 'Lib', name: 'AdditionalOptions', label: l10n.t('Additional Options') }
];

// Build Action choices offered in the file properties, per project language.
export const itemTypes = {
  dotnet: ['Compile', 'None', 'Content', 'EmbeddedResource', 'Resource', 'Page', 'ApplicationDefinition', 'AdditionalFiles'],
  cpp: ['ClCompile', 'ClInclude', 'None', 'ResourceCompile', 'CustomBuild', 'Natvis', 'Image', 'Text', 'Midl', 'MASM', 'CopyFileToFolders', 'Font', 'Xml', 'Manifest']
};
// Display names of CopyToOutputDirectory/CopyToPublishDirectory values; an absent value means "Never".
export const copyLabels: Record<string, string> = {
  '': l10n.t('Do not copy'), Never: l10n.t('Do not copy'), PreserveNewest: l10n.t('Copy if newer'), Always: l10n.t('Copy always')
};
