// Catalog of the EditorConfig options shown by the EditorConfig designer (Whitespace and Code Style tabs), with their
// values and Visual Studio defaults, and the templates of "Add > New EditorConfig" (empty, or .NET like Visual Studio's
// "EditorConfig File (.NET)" which lists every option with its default value). Code Cleanup applies these preferences.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { stream } from './Cli';
import { l10n } from './l10n';

/**
 * Code Cleanup (Analyze and Code Cleanup > Run Code Cleanup): `dotnet format` of a solution, solution filter or C# /
 * Visual Basic project, which applies the formatting, code style and analyzer preferences of the .editorconfig files to
 * the files on disk, keeping their encodings and line endings: dotnet format writes the lines it changes with the line
 * ending of the system unless `end_of_line` is set, so the files of its report that then mix both get their own line
 * ending back. Resolves with the exit code (-1 when cancelled); rejects when dotnet cannot be started.
 */
export async function codeCleanup(target: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<number> {
  const report = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-format-'));
  try {
    const code = await stream('dotnet', ['format', target, '--verbosity', 'normal', '--report', report], {
      cwd: path.dirname(target), signal, onLine, env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' }
    });
    for (const file of formattedFiles(path.join(report, 'format-report.json'))) {
      try {
        const restored = ownLineEndings(fs.readFileSync(file));
        if (restored) fs.writeFileSync(file, restored);
      } catch {
        // A file removed or locked meanwhile keeps the line endings dotnet format wrote.
      }
    }
    return code;
  } finally {
    fs.rmSync(report, { recursive: true, force: true });
  }
}

// Files changed by dotnet format, from its JSON report (none when it did not write one, such as when cancelled).
function formattedFiles(report: string): string[] {
  try {
    const entries = JSON.parse(fs.readFileSync(report, 'utf8').replace(/^\uFEFF/, '')) as { FilePath?: unknown }[];
    return [...new Set(entries.map(entry => entry.FilePath).filter((file): file is string => typeof file === 'string'))];
  } catch {
    return [];
  }
}

/**
 * Content of a file mixing CRLF and LF line endings after the lines written with `eol` (by dotnet format) get the
 * file's own line ending back, the other one. Undefined when the line endings are not mixed, and for files that are not
 * ASCII-compatible (UTF-16, UTF-32), whose line endings are not single bytes.
 */
export function ownLineEndings(bytes: Buffer, eol: string = os.EOL): Buffer | undefined {
  if (bytes.includes(0)) return undefined;
  // latin1 maps each byte to one character and back: the other bytes of UTF-8 and code page files are kept.
  const text = bytes.toString('latin1');
  const crlf = text.match(/\r\n/g)?.length ?? 0;
  const lf = text.match(/(?<!\r)\n/g)?.length ?? 0;
  if (!crlf || !lf) return undefined;
  return Buffer.from(eol === '\n' ? text.replace(/(?<!\r)\n/g, '\r\n') : text.replace(/\r\n/g, '\n'), 'latin1');
}

/** Languages an option applies to: every file, .NET (C# and Visual Basic), C# or Visual Basic. */
export type OptionLanguage = 'all' | 'dotnet' | 'cs' | 'vb';

export interface StyleOption {
  key: string;
  label: string;
  /** English category, also used as the comment above the option in the .NET template. */
  category: string;
  tab: 'whitespace' | 'codeStyle';
  language: OptionLanguage;
  /** Allowed values (other values can be typed with <Edit...> when `custom`). */
  values: string[];
  custom?: boolean;
  /** Visual Studio default value (written by the .NET template). */
  defaultValue: string;
  /** Default severity for code style options that accept "value:severity". */
  severity?: string;
}

const bool = ['true', 'false'];

/** Localized category names (the English names are the keys). */
export function categoryLabel(category: string): string {
  const labels: Record<string, string> = {
    'General': l10n.t('General'),
    'Organize usings': l10n.t('Organize usings'),
    'New line preferences': l10n.t('New line preferences'),
    'Indentation preferences': l10n.t('Indentation preferences'),
    'Space preferences': l10n.t('Space preferences'),
    'Wrapping preferences': l10n.t('Wrapping preferences'),
    'this. and Me. preferences': l10n.t('this. and Me. preferences'),
    'Language keywords vs BCL types preferences': l10n.t('Language keywords vs BCL types preferences'),
    'Parentheses preferences': l10n.t('Parentheses preferences'),
    'Modifier preferences': l10n.t('Modifier preferences'),
    'Expression-level preferences': l10n.t('Expression-level preferences'),
    'Null-checking preferences': l10n.t('Null-checking preferences'),
    'Field preferences': l10n.t('Field preferences'),
    'Parameter preferences': l10n.t('Parameter preferences'),
    'Suppression preferences': l10n.t('Suppression preferences'),
    'var preferences': l10n.t('var preferences'),
    'Expression-bodied members': l10n.t('Expression-bodied members'),
    'Pattern matching preferences': l10n.t('Pattern matching preferences'),
    'Code-block preferences': l10n.t('Code-block preferences'),
    "'using' directive preferences": l10n.t("'using' directive preferences")
  };
  return labels[category] ?? category;
}

function option(tab: StyleOption['tab'], language: OptionLanguage, category: string, key: string, label: string, values: string[],
  defaultValue: string, severity?: string, custom?: boolean): StyleOption {
  return { key, label, category, tab, language, values, defaultValue, severity, custom };
}

const ws = (language: OptionLanguage, category: string, key: string, label: string, values: string[], defaultValue: string, custom?: boolean) =>
  option('whitespace', language, category, key, label, values, defaultValue, undefined, custom);
const cs = (language: OptionLanguage, category: string, key: string, label: string, values: string[], defaultValue: string, severity?: string,
  custom?: boolean) => option('codeStyle', language, category, key, label, values, defaultValue, severity, custom);

const newLineKinds = ['all', 'none', 'accessors', 'anonymous_methods', 'anonymous_types', 'control_blocks', 'events', 'indexers', 'lambdas',
  'local_functions', 'methods', 'object_collection_array_initializers', 'properties', 'types'];
const expressionBodied = ['true', 'false', 'when_on_single_line'];
const parentheses = ['always_for_clarity', 'never_if_unnecessary'];
const csharpModifiers = 'public,private,protected,internal,file,static,extern,new,virtual,abstract,sealed,override,readonly,unsafe,required,volatile,async';
const vbModifiers = 'Partial,Default,Private,Protected,Public,Friend,NotOverridable,Overridable,MustOverride,Overloads,Overrides,MustInherit,NotInheritable,Static,Shared,Shadows,ReadOnly,WriteOnly,Dim,Const,WithEvents,Widening,Narrowing,Custom,Async,Iterator';

export function styleOptions(): StyleOption[] {
  return [
    // ---- Whitespace: general EditorConfig options ----
    ws('all', 'General', 'indent_style', l10n.t('Indent style'), ['space', 'tab'], 'space'),
    ws('all', 'General', 'indent_size', l10n.t('Indent size'), ['2', '4', '8', 'tab'], '4', true),
    ws('all', 'General', 'tab_width', l10n.t('Tab width'), ['2', '4', '8'], '4', true),
    ws('all', 'General', 'end_of_line', l10n.t('End of line'), ['crlf', 'lf', 'cr'], 'crlf'),
    ws('all', 'General', 'charset', l10n.t('Charset'), ['utf-8', 'utf-8-bom', 'utf-16le', 'utf-16be', 'latin1'], 'utf-8'),
    ws('all', 'General', 'trim_trailing_whitespace', l10n.t('Trim trailing whitespace'), bool, 'false'),
    ws('all', 'General', 'insert_final_newline', l10n.t('Insert final newline'), bool, 'false'),
    ws('all', 'General', 'max_line_length', l10n.t('Maximum line length'), ['off', '80', '100', '120'], 'off', true),
    // ---- Whitespace: .NET and C# formatting ----
    ws('dotnet', 'Organize usings', 'dotnet_sort_system_directives_first', l10n.t('Place System directives first when sorting usings'), bool, 'true'),
    ws('dotnet', 'Organize usings', 'dotnet_separate_import_directive_groups', l10n.t('Separate using directive groups'), bool, 'false'),
    ws('cs', 'New line preferences', 'csharp_new_line_before_open_brace', l10n.t('Place open brace on new line for'), newLineKinds, 'all', true),
    ws('cs', 'New line preferences', 'csharp_new_line_before_else', l10n.t('Place "else" on new line'), bool, 'true'),
    ws('cs', 'New line preferences', 'csharp_new_line_before_catch', l10n.t('Place "catch" on new line'), bool, 'true'),
    ws('cs', 'New line preferences', 'csharp_new_line_before_finally', l10n.t('Place "finally" on new line'), bool, 'true'),
    ws('cs', 'New line preferences', 'csharp_new_line_before_members_in_object_initializers', l10n.t('Place members in object initializers on new line'), bool, 'true'),
    ws('cs', 'New line preferences', 'csharp_new_line_before_members_in_anonymous_types', l10n.t('Place members in anonymous types on new line'), bool, 'true'),
    ws('cs', 'New line preferences', 'csharp_new_line_between_query_expression_clauses', l10n.t('Place query expression clauses on new line'), bool, 'true'),
    ws('cs', 'Indentation preferences', 'csharp_indent_block_contents', l10n.t('Indent block contents'), bool, 'true'),
    ws('cs', 'Indentation preferences', 'csharp_indent_braces', l10n.t('Indent open and close braces'), bool, 'false'),
    ws('cs', 'Indentation preferences', 'csharp_indent_case_contents', l10n.t('Indent case contents'), bool, 'true'),
    ws('cs', 'Indentation preferences', 'csharp_indent_case_contents_when_block', l10n.t('Indent case contents (when block)'), bool, 'true'),
    ws('cs', 'Indentation preferences', 'csharp_indent_switch_labels', l10n.t('Indent case labels'), bool, 'true'),
    ws('cs', 'Indentation preferences', 'csharp_indent_labels', l10n.t('Label indentation'), ['one_less_than_current', 'flush_left', 'no_change'], 'one_less_than_current'),
    ws('cs', 'Space preferences', 'csharp_space_after_cast', l10n.t('Insert space after cast'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_after_colon_in_inheritance_clause', l10n.t('Insert space after colon for base or interface in type declaration'), bool, 'true'),
    ws('cs', 'Space preferences', 'csharp_space_after_comma', l10n.t('Insert space after comma'), bool, 'true'),
    ws('cs', 'Space preferences', 'csharp_space_after_dot', l10n.t('Insert space after dot'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_after_keywords_in_control_flow_statements', l10n.t('Insert space after keywords in control flow statements'), bool, 'true'),
    ws('cs', 'Space preferences', 'csharp_space_after_semicolon_in_for_statement', l10n.t('Insert space after semicolon in "for" statement'), bool, 'true'),
    ws('cs', 'Space preferences', 'csharp_space_around_binary_operators', l10n.t('Spacing around binary operators'), ['before_and_after', 'none', 'ignore'], 'before_and_after'),
    ws('cs', 'Space preferences', 'csharp_space_around_declaration_statements', l10n.t('Spacing in declaration statements'), ['false', 'ignore'], 'false'),
    ws('cs', 'Space preferences', 'csharp_space_before_colon_in_inheritance_clause', l10n.t('Insert space before colon for base or interface in type declaration'), bool, 'true'),
    ws('cs', 'Space preferences', 'csharp_space_before_comma', l10n.t('Insert space before comma'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_before_dot', l10n.t('Insert space before dot'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_before_open_square_brackets', l10n.t('Insert space before open square brackets'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_before_semicolon_in_for_statement', l10n.t('Insert space before semicolon in "for" statement'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_between_empty_square_brackets', l10n.t('Insert space within empty square brackets'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_between_method_call_empty_parameter_list_parentheses', l10n.t('Insert space within empty argument list parentheses'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_between_method_call_name_and_opening_parenthesis', l10n.t('Insert space between method name and its opening parenthesis (call)'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_between_method_call_parameter_list_parentheses', l10n.t('Insert space within argument list parentheses'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_between_method_declaration_empty_parameter_list_parentheses', l10n.t('Insert space within empty parameter list parentheses'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_between_method_declaration_name_and_open_parenthesis', l10n.t('Insert space between method name and its opening parenthesis (declaration)'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_between_method_declaration_parameter_list_parentheses', l10n.t('Insert space within parameter list parentheses'), bool, 'false'),
    ws('cs', 'Space preferences', 'csharp_space_between_parentheses', l10n.t('Insert space within parentheses of'), ['false', 'control_flow_statements', 'expressions', 'type_casts'], 'false', true),
    ws('cs', 'Space preferences', 'csharp_space_between_square_brackets', l10n.t('Insert spaces within square brackets'), bool, 'false'),
    ws('cs', 'Wrapping preferences', 'csharp_preserve_single_line_blocks', l10n.t('Leave block on single line'), bool, 'true'),
    ws('cs', 'Wrapping preferences', 'csharp_preserve_single_line_statements', l10n.t('Leave statements and member declarations on the same line'), bool, 'true'),
    ws('dotnet', 'Wrapping preferences', 'dotnet_style_operator_placement_when_wrapping', l10n.t('Operator placement when wrapping'), ['beginning_of_line', 'end_of_line'], 'beginning_of_line'),
    // ---- Code Style: .NET ----
    cs('dotnet', 'this. and Me. preferences', 'dotnet_style_qualification_for_field', l10n.t('Qualify field access with this/Me'), bool, 'false', 'silent'),
    cs('dotnet', 'this. and Me. preferences', 'dotnet_style_qualification_for_property', l10n.t('Qualify property access with this/Me'), bool, 'false', 'silent'),
    cs('dotnet', 'this. and Me. preferences', 'dotnet_style_qualification_for_method', l10n.t('Qualify method access with this/Me'), bool, 'false', 'silent'),
    cs('dotnet', 'this. and Me. preferences', 'dotnet_style_qualification_for_event', l10n.t('Qualify event access with this/Me'), bool, 'false', 'silent'),
    cs('dotnet', 'Language keywords vs BCL types preferences', 'dotnet_style_predefined_type_for_locals_parameters_members', l10n.t('For locals, parameters and members'), bool, 'true', 'silent'),
    cs('dotnet', 'Language keywords vs BCL types preferences', 'dotnet_style_predefined_type_for_member_access', l10n.t('For member access expressions'), bool, 'true', 'silent'),
    cs('dotnet', 'Parentheses preferences', 'dotnet_style_parentheses_in_arithmetic_binary_operators', l10n.t('In arithmetic operators'), parentheses, 'always_for_clarity', 'silent'),
    cs('dotnet', 'Parentheses preferences', 'dotnet_style_parentheses_in_other_binary_operators', l10n.t('In other binary operators'), parentheses, 'always_for_clarity', 'silent'),
    cs('dotnet', 'Parentheses preferences', 'dotnet_style_parentheses_in_other_operators', l10n.t('In other operators'), parentheses, 'never_if_unnecessary', 'silent'),
    cs('dotnet', 'Parentheses preferences', 'dotnet_style_parentheses_in_relational_binary_operators', l10n.t('In relational operators'), parentheses, 'always_for_clarity', 'silent'),
    cs('dotnet', 'Modifier preferences', 'dotnet_style_require_accessibility_modifiers', l10n.t('Require accessibility modifiers'), ['for_non_interface_members', 'always', 'never', 'omit_if_default'], 'for_non_interface_members', 'silent'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_coalesce_expression', l10n.t('Prefer coalesce expression'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_collection_initializer', l10n.t('Prefer collection initializer'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_explicit_tuple_names', l10n.t('Prefer explicit tuple name'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_namespace_match_folder', l10n.t('Namespace must match folder structure'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_null_propagation', l10n.t('Prefer null propagation'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_object_initializer', l10n.t('Prefer object initializer'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_prefer_auto_properties', l10n.t('Prefer auto properties'), bool, 'true', 'silent'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_prefer_collection_expression', l10n.t('Prefer collection expression'), ['when_types_loosely_match', 'when_types_exactly_match', 'never'], 'when_types_loosely_match', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_prefer_compound_assignment', l10n.t('Prefer compound assignment'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_prefer_conditional_expression_over_assignment', l10n.t('Prefer conditional expression over "if" with assignments'), bool, 'true', 'silent'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_prefer_conditional_expression_over_return', l10n.t('Prefer conditional expression over "if" with returns'), bool, 'true', 'silent'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_prefer_foreach_explicit_cast_in_source', l10n.t('Add explicit cast in foreach loop'), ['when_strongly_typed', 'always'], 'when_strongly_typed', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_prefer_inferred_anonymous_type_member_names', l10n.t('Prefer inferred anonymous type member names'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_prefer_inferred_tuple_names', l10n.t('Prefer inferred tuple element names'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_prefer_is_null_check_over_reference_equality_method', l10n.t('Prefer "is null" for reference equality checks'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_prefer_simplified_boolean_expressions', l10n.t('Prefer simplified boolean expressions'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Expression-level preferences', 'dotnet_style_prefer_simplified_interpolation', l10n.t('Prefer simplified interpolation'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Field preferences', 'dotnet_style_readonly_field', l10n.t('Prefer readonly fields'), bool, 'true', 'suggestion'),
    cs('dotnet', 'Parameter preferences', 'dotnet_code_quality_unused_parameters', l10n.t('Avoid unused parameters'), ['all', 'non_public'], 'all', 'suggestion'),
    cs('dotnet', 'Suppression preferences', 'dotnet_remove_unnecessary_suppression_exclusions', l10n.t('Avoid unnecessary suppressions (exclusions)'), ['none', 'all'], 'none', undefined, true),
    // ---- Code Style: C# ----
    cs('cs', 'var preferences', 'csharp_style_var_for_built_in_types', l10n.t('For built-in types'), bool, 'false', 'silent'),
    cs('cs', 'var preferences', 'csharp_style_var_when_type_is_apparent', l10n.t('When variable type is apparent'), bool, 'false', 'silent'),
    cs('cs', 'var preferences', 'csharp_style_var_elsewhere', l10n.t('Elsewhere'), bool, 'false', 'silent'),
    cs('cs', 'Expression-bodied members', 'csharp_style_expression_bodied_methods', l10n.t('Use expression body for methods'), expressionBodied, 'false', 'silent'),
    cs('cs', 'Expression-bodied members', 'csharp_style_expression_bodied_constructors', l10n.t('Use expression body for constructors'), expressionBodied, 'false', 'silent'),
    cs('cs', 'Expression-bodied members', 'csharp_style_expression_bodied_operators', l10n.t('Use expression body for operators'), expressionBodied, 'false', 'silent'),
    cs('cs', 'Expression-bodied members', 'csharp_style_expression_bodied_properties', l10n.t('Use expression body for properties'), expressionBodied, 'true', 'silent'),
    cs('cs', 'Expression-bodied members', 'csharp_style_expression_bodied_indexers', l10n.t('Use expression body for indexers'), expressionBodied, 'true', 'silent'),
    cs('cs', 'Expression-bodied members', 'csharp_style_expression_bodied_accessors', l10n.t('Use expression body for accessors'), expressionBodied, 'true', 'silent'),
    cs('cs', 'Expression-bodied members', 'csharp_style_expression_bodied_lambdas', l10n.t('Use expression body for lambdas'), expressionBodied, 'true', 'silent'),
    cs('cs', 'Expression-bodied members', 'csharp_style_expression_bodied_local_functions', l10n.t('Use expression body for local functions'), expressionBodied, 'false', 'silent'),
    cs('cs', 'Pattern matching preferences', 'csharp_style_pattern_matching_over_as_with_null_check', l10n.t('Prefer pattern matching over "as" with "null" check'), bool, 'true', 'suggestion'),
    cs('cs', 'Pattern matching preferences', 'csharp_style_pattern_matching_over_is_with_cast_check', l10n.t('Prefer pattern matching over "is" with "cast" check'), bool, 'true', 'suggestion'),
    cs('cs', 'Pattern matching preferences', 'csharp_style_prefer_extended_property_pattern', l10n.t('Prefer extended property pattern'), bool, 'true', 'suggestion'),
    cs('cs', 'Pattern matching preferences', 'csharp_style_prefer_not_pattern', l10n.t('Prefer pattern matching over mixed type check'), bool, 'true', 'suggestion'),
    cs('cs', 'Pattern matching preferences', 'csharp_style_prefer_pattern_matching', l10n.t('Prefer pattern matching'), bool, 'true', 'silent'),
    cs('cs', 'Pattern matching preferences', 'csharp_style_prefer_switch_expression', l10n.t('Prefer switch expression'), bool, 'true', 'suggestion'),
    cs('cs', 'Null-checking preferences', 'csharp_style_conditional_delegate_call', l10n.t('Prefer conditional delegate call'), bool, 'true', 'suggestion'),
    cs('cs', 'Null-checking preferences', 'csharp_style_prefer_null_check_over_type_check', l10n.t('Prefer null check over type check'), bool, 'true', 'suggestion'),
    cs('cs', 'Null-checking preferences', 'csharp_style_throw_expression', l10n.t('Prefer throw-expression'), bool, 'true', 'suggestion'),
    cs('cs', 'Modifier preferences', 'csharp_prefer_static_local_function', l10n.t('Prefer static local functions'), bool, 'true', 'suggestion'),
    cs('cs', 'Modifier preferences', 'csharp_prefer_static_anonymous_function', l10n.t('Prefer static anonymous functions'), bool, 'true', 'suggestion'),
    cs('cs', 'Modifier preferences', 'csharp_style_prefer_readonly_struct', l10n.t('Prefer readonly struct'), bool, 'true', 'suggestion'),
    cs('cs', 'Modifier preferences', 'csharp_style_prefer_readonly_struct_member', l10n.t('Prefer readonly struct members'), bool, 'true', 'suggestion'),
    cs('cs', 'Modifier preferences', 'csharp_preferred_modifier_order', l10n.t('Preferred modifier order'), [csharpModifiers], csharpModifiers, 'suggestion', true),
    cs('cs', 'Code-block preferences', 'csharp_prefer_braces', l10n.t('Prefer braces'), ['true', 'false', 'when_multiline'], 'true', 'silent'),
    cs('cs', 'Code-block preferences', 'csharp_prefer_simple_using_statement', l10n.t('Prefer simple "using" statement'), bool, 'true', 'suggestion'),
    cs('cs', 'Code-block preferences', 'csharp_style_namespace_declarations', l10n.t('Namespace declarations'), ['block_scoped', 'file_scoped'], 'block_scoped', 'silent'),
    cs('cs', 'Code-block preferences', 'csharp_style_prefer_method_group_conversion', l10n.t('Prefer method group conversion'), bool, 'true', 'silent'),
    cs('cs', 'Code-block preferences', 'csharp_style_prefer_primary_constructors', l10n.t('Prefer primary constructors'), bool, 'true', 'suggestion'),
    cs('cs', 'Code-block preferences', 'csharp_style_prefer_top_level_statements', l10n.t('Prefer top-level statements'), bool, 'true', 'silent'),
    cs('cs', 'Expression-level preferences', 'csharp_prefer_simple_default_expression', l10n.t('Prefer simple "default" expression'), bool, 'true', 'suggestion'),
    cs('cs', 'Expression-level preferences', 'csharp_style_deconstructed_variable_declaration', l10n.t('Prefer deconstructed variable declaration'), bool, 'true', 'suggestion'),
    cs('cs', 'Expression-level preferences', 'csharp_style_implicit_object_creation_when_type_is_apparent', l10n.t('Prefer "new(...)" when type is apparent'), bool, 'true', 'suggestion'),
    cs('cs', 'Expression-level preferences', 'csharp_style_inlined_variable_declaration', l10n.t('Prefer inlined variable declaration'), bool, 'true', 'suggestion'),
    cs('cs', 'Expression-level preferences', 'csharp_style_prefer_index_operator', l10n.t('Prefer index operator'), bool, 'true', 'suggestion'),
    cs('cs', 'Expression-level preferences', 'csharp_style_prefer_local_over_anonymous_function', l10n.t('Prefer local function over anonymous function'), bool, 'true', 'suggestion'),
    cs('cs', 'Expression-level preferences', 'csharp_style_prefer_range_operator', l10n.t('Prefer range operator'), bool, 'true', 'suggestion'),
    cs('cs', 'Expression-level preferences', 'csharp_style_prefer_tuple_swap', l10n.t('Prefer tuple swap'), bool, 'true', 'suggestion'),
    cs('cs', 'Expression-level preferences', 'csharp_style_prefer_utf8_string_literals', l10n.t('Prefer UTF-8 string literals'), bool, 'true', 'suggestion'),
    cs('cs', 'Expression-level preferences', 'csharp_style_unused_value_assignment_preference', l10n.t('Avoid unused value assignments'), ['discard_variable', 'unused_local_variable'], 'discard_variable', 'suggestion'),
    cs('cs', 'Expression-level preferences', 'csharp_style_unused_value_expression_statement_preference', l10n.t('Avoid expression statements that implicitly ignore value'), ['discard_variable', 'unused_local_variable'], 'discard_variable', 'silent'),
    cs('cs', "'using' directive preferences", 'csharp_using_directive_placement', l10n.t("Preferred 'using' directive placement"), ['outside_namespace', 'inside_namespace'], 'outside_namespace', 'silent'),
    // ---- Code Style: Visual Basic ----
    cs('vb', 'Modifier preferences', 'visual_basic_preferred_modifier_order', l10n.t('Preferred modifier order'), [vbModifiers], vbModifiers, 'suggestion', true),
    cs('vb', 'Expression-level preferences', 'visual_basic_style_prefer_isnot_expression', l10n.t('Prefer "IsNot" expression'), bool, 'true', 'suggestion'),
    cs('vb', 'Expression-level preferences', 'visual_basic_style_prefer_simplified_object_creation', l10n.t('Prefer simplified object creation'), bool, 'true', 'suggestion'),
    cs('vb', 'Expression-level preferences', 'visual_basic_style_unused_value_assignment_preference', l10n.t('Avoid unused value assignments'), ['unused_local_variable'], 'unused_local_variable', 'suggestion', true),
    cs('vb', 'Expression-level preferences', 'visual_basic_style_unused_value_expression_statement_preference', l10n.t('Avoid expression statements that implicitly ignore value'), ['unused_local_variable'], 'unused_local_variable', 'silent', true)
  ];
}

/** Whether an option applies to a section that matches C# (cs) and/or Visual Basic (vb) source files. */
export function optionApplies(option: StyleOption, languages: { cs: boolean; vb: boolean }): boolean {
  switch (option.language) {
    case 'all': return true;
    case 'dotnet': return languages.cs || languages.vb;
    case 'cs': return languages.cs;
    case 'vb': return languages.vb;
  }
}

// ---- Naming styles ----

export const symbolKinds = ['namespace', 'class', 'struct', 'interface', 'enum', 'property', 'method', 'field', 'event', 'delegate',
  'parameter', 'type_parameter', 'local', 'local_function'];
export const accessibilities = ['public', 'internal', 'private', 'protected', 'protected_internal', 'private_protected', 'local'];
export const modifiers = ['abstract', 'async', 'const', 'readonly', 'static'];
export const capitalizations = ['pascal_case', 'camel_case', 'first_word_upper', 'all_upper', 'all_lower'];

const allAccessibilities = 'public, internal, private, protected, protected_internal, private_protected';

const defaultNaming = (eol: string) => [
  '#### Naming styles ####', '',
  '# Naming rules', '',
  'dotnet_naming_rule.interface_should_be_begins_with_i.severity = suggestion',
  'dotnet_naming_rule.interface_should_be_begins_with_i.symbols = interface',
  'dotnet_naming_rule.interface_should_be_begins_with_i.style = begins_with_i', '',
  'dotnet_naming_rule.types_should_be_pascal_case.severity = suggestion',
  'dotnet_naming_rule.types_should_be_pascal_case.symbols = types',
  'dotnet_naming_rule.types_should_be_pascal_case.style = pascal_case', '',
  'dotnet_naming_rule.non_field_members_should_be_pascal_case.severity = suggestion',
  'dotnet_naming_rule.non_field_members_should_be_pascal_case.symbols = non_field_members',
  'dotnet_naming_rule.non_field_members_should_be_pascal_case.style = pascal_case', '',
  '# Symbol specifications', '',
  'dotnet_naming_symbols.interface.applicable_kinds = interface',
  `dotnet_naming_symbols.interface.applicable_accessibilities = ${allAccessibilities}`,
  'dotnet_naming_symbols.interface.required_modifiers = ', '',
  'dotnet_naming_symbols.types.applicable_kinds = class, struct, interface, enum',
  `dotnet_naming_symbols.types.applicable_accessibilities = ${allAccessibilities}`,
  'dotnet_naming_symbols.types.required_modifiers = ', '',
  'dotnet_naming_symbols.non_field_members.applicable_kinds = property, event, method',
  `dotnet_naming_symbols.non_field_members.applicable_accessibilities = ${allAccessibilities}`,
  'dotnet_naming_symbols.non_field_members.required_modifiers = ', '',
  '# Naming styles', '',
  'dotnet_naming_style.pascal_case.required_prefix = ',
  'dotnet_naming_style.pascal_case.required_suffix = ',
  'dotnet_naming_style.pascal_case.word_separator = ',
  'dotnet_naming_style.pascal_case.capitalization = pascal_case', '',
  'dotnet_naming_style.begins_with_i.required_prefix = I',
  'dotnet_naming_style.begins_with_i.required_suffix = ',
  'dotnet_naming_style.begins_with_i.word_separator = ',
  'dotnet_naming_style.begins_with_i.capitalization = pascal_case'
].join(eol);

/**
 * Text of a new .editorconfig. `empty`: a single "[*]" section. Otherwise the .NET template: a "[*.cs]" or "[*.vb]"
 * section with every option of the catalog at its default value and the default naming rules, like Visual Studio.
 * `root` adds "root = true" (used when no .editorconfig applies from a parent folder).
 */
export function editorConfigTemplate(kind: 'empty' | 'dotnet', language: 'cs' | 'vb', root: boolean, eol = '\r\n'): string {
  const lines: string[] = [];
  if (root) lines.push('# Remove the line below if you want to inherit .editorconfig settings from higher directories', 'root = true', '');
  if (kind === 'empty') {
    lines.push('[*]', '');
    return lines.join(eol);
  }
  lines.push(language === 'vb' ? '# Visual Basic files' : '# C# files', language === 'vb' ? '[*.vb]' : '[*.cs]', '');
  const options = styleOptions().filter(o => optionApplies(o, { cs: language === 'cs', vb: language === 'vb' }));
  const write = (title: string, list: StyleOption[]) => {
    if (!list.length) return;
    lines.push(`#### ${title} ####`, '');
    let category: string | undefined;
    for (const o of list) {
      if (o.category !== category) {
        if (category !== undefined) lines.push('');
        lines.push(`# ${o.category}`);
        category = o.category;
      }
      lines.push(`${o.key} = ${o.severity ? `${o.defaultValue}:${o.severity}` : o.defaultValue}`);
    }
    lines.push('');
  };
  write('Core EditorConfig Options', options.filter(o => o.language === 'all'));
  write('.NET Coding Conventions', options.filter(o => o.language === 'dotnet'));
  write(language === 'vb' ? 'Visual Basic Coding Conventions' : 'C# Coding Conventions', options.filter(o => o.language === language && o.tab === 'codeStyle'));
  if (language === 'cs') write('C# Formatting Rules', options.filter(o => o.language === 'cs' && o.tab === 'whitespace'));
  lines.push(defaultNaming(eol), '');
  return lines.join(eol);
}
