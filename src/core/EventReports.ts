// .NET Async and Database tools of the Diagnostic Tools window, like the tools of Visual Studio's Performance Profiler:
// the EventPipe providers that dotnet-trace enables and the reports read from the trace (src/core/NetTrace.ts).
//  - .NET Async: the asynchronous operations the runtime traces (TplEventSource's causality events: async methods,
//    Task.Delay, Task.WhenAll...), by operation and one by one, with their duration, thread and outcome.
//  - Database: the commands run through Entity Framework Core and SqlClient (Microsoft.Data.SqlClient and
//    System.Data.SqlClient), reported by their DiagnosticSource events, with their text, duration, database and error.
import { l10n } from './l10n';
import { NetTrace, TraceEvent } from './NetTrace';

export const tplProvider = 'System.Threading.Tasks.TplEventSource';
export const diagnosticSourceProvider = 'Microsoft-Diagnostics-DiagnosticSource';

/** TplEventSource's AsyncCausalityOperation keyword (TraceOperationBegin and TraceOperationEnd), informational level. */
export const asyncProviders = `${tplProvider}:0x8:4`;

// The DiagnosticSource events of the database commands, each with the only properties read here (the leading '-' leaves
// out the others). Keywords: Events, and Messages for the problems of the specifications.
const connection = 'Database=Command.Connection.Database;DataSource=Command.Connection.DataSource';
const sqlClient = (library: string) => [
  `SqlClientDiagnosticListener/${library}.WriteCommandBefore:-OperationId`,
  `SqlClientDiagnosticListener/${library}.WriteCommandAfter:-OperationId;CommandText=Command.CommandText;${connection}`,
  `SqlClientDiagnosticListener/${library}.WriteCommandError:-OperationId;CommandText=Command.CommandText;${connection};Error=Exception.Message`
];
const efCommand = 'Microsoft.EntityFrameworkCore/Microsoft.EntityFrameworkCore.Database.Command';
export const databaseSpecs = [
  `${efCommand}.CommandExecuted:-CommandText=Command.CommandText;DurationTicks=Duration.Ticks;${connection}`,
  `${efCommand}.CommandError:-CommandText=Command.CommandText;DurationTicks=Duration.Ticks;${connection};Error=Exception.Message`,
  ...sqlClient('Microsoft.Data.SqlClient'), ...sqlClient('System.Data.SqlClient')
];
export const databaseProviders = `${diagnosticSourceProvider}:0x3:5:FilterAndPayloadSpecs="${databaseSpecs.join('\n')}"`;

// ===== .NET Async =====

export type AsyncStatus = 'completed' | 'canceled' | 'faulted' | 'running';

export interface AsyncActivity {
  task: number;
  /** Operation as the runtime names it: "Async: <LoadAsync>d__0", "Task.Delay"... */
  operation: string;
  /** Method of an async state machine ("LoadAsync"), else the operation. */
  name: string;
  thread: number;
  /** Milliseconds since the start of the trace. */
  start: number;
  /** Milliseconds; null when it still runs at the end of the trace. */
  duration: number | null;
  status: AsyncStatus;
}

export interface AsyncOperation {
  operation: string;
  name: string;
  count: number;
  completed: number;
  canceled: number;
  faulted: number;
  running: number;
  /** Milliseconds, of the finished activities. */
  total: number;
  average: number;
  max: number;
}

export interface AsyncReport {
  /** Milliseconds covered by the trace. */
  duration: number;
  /** Longest total duration first. */
  operations: AsyncOperation[];
  /** Longest first (those still running by their time so far). */
  activities: AsyncActivity[];
  /** Activities started during the trace. */
  count: number;
  /** Events of the trace left out beyond its event limit. */
  truncated: number;
}

/**
 * Method of an async state machine named by the compiler: "Async: <LoadAsync>d__0" → LoadAsync, "<<Main>$>d__0" (top-level
 * statements) → Main, "<<Main>g__Local|0_0>d" (local function) → Local, "<<Run>b__0_0>d" (lambda) → Run (lambda).
 */
export function asyncMethodName(operation: string): string {
  const match = /^Async: <(.*)>d(?:__\d+)?$/.exec(operation);
  if (!match) return operation;
  const inner = match[1];
  const local = /g__([^|]+)\|/.exec(inner);
  if (local) return local[1];
  const topLevel = (name: string) => name.replace(/^<(.+)>\$$/, '$1');
  const lambda = /^<(.+)>b__/.exec(inner);
  if (lambda) return l10n.t('{0} (lambda)', topLevel(lambda[1]));
  return topLevel(inner);
}

const asyncStatuses: Record<number, AsyncStatus> = { 1: 'completed', 2: 'canceled', 3: 'faulted' };

export function asyncReport(trace: NetTrace, limit = 1000): AsyncReport {
  const open = new Map<number, AsyncActivity>();
  const activities: AsyncActivity[] = [];
  for (const event of trace.events) {
    if (event.provider !== tplProvider) continue;
    const task = Number(event.payload.TaskID);
    if (event.name === 'TraceOperationBegin') {
      const operation = String(event.payload.OperationName ?? '');
      const activity: AsyncActivity = { task, operation, name: asyncMethodName(operation), thread: event.thread, start: event.time, duration: null, status: 'running' };
      open.set(task, activity);
      activities.push(activity);
    } else if (event.name === 'TraceOperationEnd') {
      // Operations started before the trace are left out.
      const activity = open.get(task);
      if (!activity) continue;
      open.delete(task);
      activity.duration = Math.max(0, event.time - activity.start);
      activity.status = asyncStatuses[Number(event.payload.Status)] ?? 'completed';
    }
  }
  const operations = new Map<string, AsyncOperation>();
  for (const activity of activities) {
    let entry = operations.get(activity.operation);
    if (!entry) {
      entry = { operation: activity.operation, name: activity.name, count: 0, completed: 0, canceled: 0, faulted: 0, running: 0, total: 0, average: 0, max: 0 };
      operations.set(activity.operation, entry);
    }
    entry.count++;
    entry[activity.status]++;
    if (activity.duration !== null) {
      entry.total += activity.duration;
      entry.max = Math.max(entry.max, activity.duration);
    }
  }
  for (const entry of operations.values()) entry.average = entry.count > entry.running ? entry.total / (entry.count - entry.running) : 0;
  const length = (activity: AsyncActivity) => activity.duration ?? Math.max(0, trace.duration - activity.start);
  return {
    duration: trace.duration,
    operations: [...operations.values()].sort((a, b) => b.total - a.total || b.count - a.count || a.name.localeCompare(b.name)),
    activities: [...activities].sort((a, b) => length(b) - length(a) || a.start - b.start).slice(0, limit),
    count: activities.length,
    truncated: trace.truncated
  };
}

// ===== Database =====

export interface DatabaseCommand {
  text: string;
  /** Entity Framework Core, Microsoft.Data.SqlClient or System.Data.SqlClient. */
  source: string;
  database: string;
  /** Data source of the connection: server, file... */
  server: string;
  thread: number;
  /** Milliseconds since the start of the trace. */
  start: number;
  /** Milliseconds; null when the trace misses the start of the command. */
  duration: number | null;
  error: string | null;
}

export interface DatabaseQuery {
  text: string;
  count: number;
  errors: number;
  /** Milliseconds, of the commands whose duration is known. */
  total: number;
  average: number;
  max: number;
}

export interface DatabaseReport {
  duration: number;
  /** In time order. */
  commands: DatabaseCommand[];
  /** The commands grouped by text, longest total duration first. */
  queries: DatabaseQuery[];
  /** Commands found (the list keeps the first ones up to its limit). */
  count: number;
  truncated: number;
}

// Arguments of a DiagnosticSource event: the Key/Value pairs of its Arguments field.
function argumentsOf(event: TraceEvent): Record<string, string> {
  const values: Record<string, string> = {};
  const list = event.payload.Arguments;
  if (Array.isArray(list)) {
    for (const entry of list as { Key?: unknown; Value?: unknown }[]) if (typeof entry?.Key === 'string') values[entry.Key] = String(entry.Value ?? '');
  }
  return values;
}

export function databaseReport(trace: NetTrace, limit = 5000): DatabaseReport {
  const ef: DatabaseCommand[] = [];
  const sql: DatabaseCommand[] = [];
  // SqlClient commands by operation id: the time of their Before event.
  const started = new Map<string, number>();
  for (const event of trace.events) {
    if (event.provider !== diagnosticSourceProvider || event.name !== 'Event') continue;
    const name = String(event.payload.EventName ?? '');
    const values = argumentsOf(event);
    const command = (source: string, start: number, duration: number | null): DatabaseCommand => ({
      text: values.CommandText ?? '', source, database: values.Database ?? '', server: values.DataSource ?? '', thread: event.thread, start, duration,
      error: values.Error || null
    });
    if (/^Microsoft\.EntityFrameworkCore\.Database\.Command\.Command(Executed|Error)$/.test(name)) {
      // Logged when the command ends, with its duration.
      const ticks = Number(values.DurationTicks);
      const duration = values.DurationTicks && Number.isFinite(ticks) ? ticks / 10000 : null;
      ef.push(command('Entity Framework Core', duration === null ? event.time : Math.max(0, event.time - duration), duration));
      continue;
    }
    const match = /^(Microsoft\.Data\.SqlClient|System\.Data\.SqlClient)\.WriteCommand(Before|After|Error)$/.exec(name);
    if (!match) continue;
    const id = values.OperationId ?? '';
    if (match[2] === 'Before') {
      started.set(id, event.time);
      continue;
    }
    const start = started.get(id);
    started.delete(id);
    sql.push(command(match[1], start ?? event.time, start === undefined ? null : Math.max(0, event.time - start)));
  }
  // Commands run by Entity Framework Core on SqlClient are reported by both: each Entity Framework Core command hides the
  // SqlClient command of the same text run within it (its start comes from its end minus its duration, and its event is
  // written a moment after the command ends).
  const margin = 50;
  const pending = new Map<string, DatabaseCommand[]>();
  for (const command of ef) {
    const list = pending.get(command.text);
    if (list) list.push(command);
    else pending.set(command.text, [command]);
  }
  const kept = sql.filter(command => {
    const list = pending.get(command.text);
    const end = command.start + (command.duration ?? 0);
    const index = list ? list.findIndex(outer => command.start >= outer.start - margin && end <= outer.start + (outer.duration ?? 0) + margin) : -1;
    if (index < 0) return true;
    list!.splice(index, 1);
    return false;
  });
  const commands = [...ef, ...kept].sort((a, b) => a.start - b.start);
  const queries = new Map<string, DatabaseQuery & { timed: number }>();
  for (const command of commands) {
    let entry = queries.get(command.text);
    if (!entry) queries.set(command.text, entry = { text: command.text, count: 0, errors: 0, total: 0, average: 0, max: 0, timed: 0 });
    entry.count++;
    if (command.error) entry.errors++;
    if (command.duration !== null) {
      entry.timed++;
      entry.total += command.duration;
      entry.max = Math.max(entry.max, command.duration);
    }
  }
  return {
    duration: trace.duration,
    commands: commands.slice(0, limit),
    queries: [...queries.values()].map(({ timed, ...entry }) => ({ ...entry, average: timed ? entry.total / timed : 0 }))
      .sort((a, b) => b.total - a.total || b.count - a.count || a.text.localeCompare(b.text)),
    count: commands.length,
    truncated: trace.truncated
  };
}
