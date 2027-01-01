// Conversion of legacy C# projects (.NET Framework, non-SDK format) to SDK-style projects that keep their target
// framework, through the .NET helper (core/Features/Legacy/SdkConversion.cs): the converted project is evaluated by
// MSBuild in every configuration before it is proposed, and again after it is written.
import { invoke, Settings } from './SolutionParser';

export interface SdkConversionAnalysis {
  project: string;
  /** False when the project cannot be converted (already SDK-style, packages.config, web project...), with the reason. */
  supported: boolean;
  reason: string | null;
  /** Target framework of the converted project (net472...). */
  framework: string | null;
  /** Converted project file. */
  text: string | null;
  /** Configuration|Platform pairs in which MSBuild evaluates both projects the same way. */
  configurations: string[];
  warnings: string[];
  /** What the conversion removes, adds and keeps. */
  changes: string[];
}

export interface SdkConversionResult {
  /** Backup folder: <solution>\MigrationBackup\<id>\<project>, with the project file and the report. */
  backup: string;
  /** SdkConversionReport.md in the backup folder. */
  report: string;
  framework: string;
  warnings: string[];
}

export function analyzeSdkConversion(solution: string, project: string, settings?: Settings): Promise<SdkConversionAnalysis> {
  return invoke(solution, { action: 'sdkConversion', project }, settings);
}

/** Converts the project; `text` is the analysis text that was shown, and the helper refuses if the result differs. */
export function convertToSdk(solution: string, project: string, text: string, settings?: Settings): Promise<SdkConversionResult> {
  return invoke(solution, { action: 'convertToSdk', project, data: { text } }, settings);
}
