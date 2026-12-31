// Advanced solution management: solution filters, solution items and folders, shared projects, web site projects, unavailable projects, Solution Explorer views.
import * as vscode from 'vscode';
import { SolutionExplorer, SolutionNode } from '../views/SolutionExplorer';
import { registerFilters } from './solution/filters';
import { registerItems } from './solution/items';
import { registerShared } from './solution/shared';
import { registerUnavailable } from './solution/unavailable';
import { registerViews } from './solution/views';
import { registerWebSite } from './solution/website';

export function registerSolutionFeatures(context: vscode.ExtensionContext, explorer: SolutionExplorer, view: vscode.TreeView<SolutionNode>): void {
  void view;
  registerFilters(context, explorer);
  registerItems(context, explorer);
  registerShared(context, explorer);
  registerWebSite(context, explorer);
  registerUnavailable(context, explorer);
  registerViews(context, explorer);
}
