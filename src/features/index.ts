// Feature areas beyond the core Solution Explorer, one module per area (see CONTRIBUTING.md, "Feature areas").
// Each module registers its commands (registerFeature), windows, designers (windows/editors.ts) and Property Pages
// tools (registerProjectTool); its menus and contributions live in scripts/manifest/<area>.js and its .NET helper
// actions in core/Features/<Area>Features.cs.
import * as vscode from 'vscode';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { registerSolutionFeatures } from './solution';
import { registerProjectFeatures } from './projects';
import { registerCppFeatures } from './cpp';
import { registerResourceFeatures } from './resources';
import { registerServiceFeatures } from './services';
import { registerAnalysisFeatures } from './analysis';
import { registerDiagnosticsFeatures } from './diagnostics';
import { registerIntegrationFeatures } from './integration';

export function registerFeatures(context: vscode.ExtensionContext, explorer: SolutionExplorer, view: vscode.TreeView<SolutionNode>): void {
  registerSolutionFeatures(context, explorer, view);
  registerProjectFeatures(context, explorer, view);
  registerCppFeatures(context, explorer, view);
  registerResourceFeatures(context, explorer, view);
  registerServiceFeatures(context, explorer, view);
  registerAnalysisFeatures(context, explorer, view);
  registerDiagnosticsFeatures(context, explorer, view);
  registerIntegrationFeatures(context, explorer, view);
}
