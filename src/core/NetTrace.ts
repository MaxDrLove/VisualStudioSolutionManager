// EventPipe traces (.nettrace files written by dotnet-trace and the .NET runtime: the FastSerialization-based NetTrace
// format, Trace object version 4, metadata version 5): the events of chosen providers with their payload decoded from the
// metadata the trace carries. Stacks, sequence points and the payloads of the other providers are skipped.
// Format: https://github.com/microsoft/perfview/blob/main/src/TraceEvent/EventPipe/NetTraceFormat_v5.md
import { l10n } from './l10n';

export interface TraceEvent {
  provider: string;
  /** Event id within its provider (0 for self-describing events, such as DiagnosticSource's). */
  id: number;
  name: string;
  /** Thread the event describes. */
  thread: number;
  /** Milliseconds since the start of the trace. */
  time: number;
  payload: Record<string, unknown>;
}

export interface NetTrace {
  pid: number;
  pointerSize: number;
  /** Start of the trace (UTC). */
  start: Date;
  /** Milliseconds from the start of the trace to its last event. */
  duration: number;
  /** Events of the chosen providers, in time order. */
  events: TraceEvent[];
  /** Events of the chosen providers left out beyond the limit. */
  truncated: number;
  /** The file ends before its end marker (the trace was stopped while it was written): the events read so far are kept. */
  incomplete: boolean;
}

// FastSerialization tags.
const nullReference = 1;
const beginObject = 5;
const endObject = 6;
// EventPipe type codes: System.TypeCode, plus Guid (17) and Array (19).
const type = {
  object: 1, boolean: 3, char: 4, sbyte: 5, byte: 6, int16: 7, uint16: 8, int32: 9, uint32: 10, int64: 11, uint64: 12, single: 13,
  double: 14, decimal: 15, dateTime: 16, guid: 17, string: 18, array: 19
} as const;

interface Field { name: string; type: number; element?: number; fields?: Field[] }
interface Metadata { provider: string; id: number; name: string; fields: Field[] }

class FormatError extends Error {}

class Reader {
  constructor(readonly data: Buffer, public offset: number, readonly end: number) {}

  private take(count: number): number {
    const at = this.offset;
    if (count < 0 || at + count > this.end) throw new FormatError('truncated');
    this.offset = at + count;
    return at;
  }

  u8(): number { return this.data[this.take(1)]; }
  i8(): number { return this.data.readInt8(this.take(1)); }
  i16(): number { return this.data.readInt16LE(this.take(2)); }
  u16(): number { return this.data.readUInt16LE(this.take(2)); }
  i32(): number { return this.data.readInt32LE(this.take(4)); }
  u32(): number { return this.data.readUInt32LE(this.take(4)); }
  i64(): number { return Number(this.data.readBigInt64LE(this.take(8))); }
  u64(): number { return Number(this.data.readBigUInt64LE(this.take(8))); }
  big64(): bigint { return this.data.readBigInt64LE(this.take(8)); }
  f32(): number { return this.data.readFloatLE(this.take(4)); }
  f64(): number { return this.data.readDoubleLE(this.take(8)); }
  skip(count: number): void { this.take(count); }

  /** The next `count` bytes, as a reader of their own. */
  sub(count: number): Reader {
    const at = this.take(count);
    return new Reader(this.data, at, at + count);
  }

  /** Variable-length unsigned integer: 7 bits per byte, least significant first, high bit set when another byte follows. */
  varint(): number {
    let value = 0;
    for (let shift = 0; shift < 70; shift += 7) {
      const byte = this.u8();
      value += (byte & 0x7f) * 2 ** shift;
      if (!(byte & 0x80)) return value;
    }
    throw new FormatError('varint');
  }

  /** Variable-length 64-bit integer, exactly (timestamp deltas). */
  varbig(): bigint {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = this.u8();
      value |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) return value;
    }
    throw new FormatError('varint');
  }

  guid(): string {
    const at = this.take(16);
    const d = this.data;
    const hex = (value: number, digits: number) => value.toString(16).padStart(digits, '0');
    return `${hex(d.readUInt32LE(at), 8)}-${hex(d.readUInt16LE(at + 4), 4)}-${hex(d.readUInt16LE(at + 6), 4)}-` +
      `${d.toString('hex', at + 8, at + 10)}-${d.toString('hex', at + 10, at + 16)}`;
  }

  /** UTF-16 string ending with a null character. */
  utf16(): string {
    const start = this.offset;
    let at = start;
    while (at + 1 < this.end && (this.data[at] !== 0 || this.data[at + 1] !== 0)) at += 2;
    if (at + 1 >= this.end) throw new FormatError('string');
    this.offset = at + 2;
    return this.data.toString('utf16le', start, at);
  }

  /** FastSerialization string: byte count, then UTF-8. */
  text(): string {
    const length = this.i32();
    const at = this.take(length);
    return this.data.toString('utf8', at, at + length);
  }

  /** Blocks are aligned on 4 bytes of the file. */
  align(): void {
    this.offset = Math.ceil(this.offset / 4) * 4;
  }
}

// Field descriptions of a metadata record: version 1 (type, nested fields, name) or the version 2 parameters of the
// V2Params tag (size, name, type, array element type, nested fields), which describe arrays.
function readFields(reader: Reader, v2: boolean): Field[] {
  const count = reader.i32();
  const fields: Field[] = [];
  for (let i = 0; i < count; i++) {
    if (v2) {
      const field = reader.sub(reader.i32() - 4);
      const name = field.utf16();
      const code = field.i32();
      const element = code === type.array ? field.i32() : undefined;
      fields.push({ name, type: code, element, fields: (element ?? code) === type.object ? readFields(field, true) : undefined });
    } else {
      const code = reader.i32();
      const nested = code === type.object ? readFields(reader, false) : undefined;
      fields.push({ name: reader.utf16(), type: code, fields: nested });
    }
  }
  return fields;
}

function readMetadata(reader: Reader): Metadata & { key: number } {
  const key = reader.i32();
  const provider = reader.utf16();
  const id = reader.i32();
  const name = reader.utf16();
  reader.skip(16); // keywords, version, level
  let fields = readFields(reader, false);
  // Version 5 tags: the opcode, and the version 2 parameters replacing the (empty) version 1 fields.
  while (reader.offset + 5 <= reader.end) {
    const size = reader.i32();
    const kind = reader.u8();
    const tag = reader.sub(size);
    if (kind === 2) fields = readFields(tag, true);
  }
  return { key, provider, id, name, fields };
}

function readValue(reader: Reader, code: number, field: Field): unknown {
  switch (code) {
    case type.object: return readPayload(reader, field.fields ?? []);
    case type.boolean: return reader.i32() !== 0;
    case type.char: return String.fromCharCode(reader.u16());
    case type.sbyte: return reader.i8();
    case type.byte: return reader.u8();
    case type.int16: return reader.i16();
    case type.uint16: return reader.u16();
    case type.int32: return reader.i32();
    case type.uint32: return reader.u32();
    case type.int64: return reader.i64();
    case type.uint64: return reader.u64();
    case type.single: return reader.f32();
    case type.double: return reader.f64();
    case type.decimal: reader.skip(16); return null;
    // FILETIME (100 ns since 1601).
    case type.dateTime: return new Date(reader.i64() / 10000 - 11644473600000);
    case type.guid: return reader.guid();
    case type.string: return reader.utf16();
    case type.array: return Array.from({ length: reader.u16() }, () => readValue(reader, field.element ?? 0, field));
    default: throw new FormatError(`type ${code}`);
  }
}

function readPayload(reader: Reader, fields: readonly Field[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) values[field.name] = readValue(reader, field.type, field);
  return values;
}

interface Header { metadata: number; thread: number; timestamp: bigint; size: number }

// Event blobs of an EventBlock or a MetadataBlock, with compressed headers (flags bit 0 of the block) or not.
function readBlock(reader: Reader, visit: (header: Header, payload: Reader) => void): void {
  const start = reader.offset;
  const headerSize = reader.i16();
  const flags = reader.i16();
  reader.offset = start + headerSize;
  // Compressed headers repeat or add to the previous header of the block, which starts zeroed. The events of a block are
  // not in time order: a timestamp delta can be negative, written as its 64-bit two's complement.
  const header: Header = { metadata: 0, thread: 0, timestamp: 0n, size: 0 };
  while (reader.offset < reader.end) {
    if (flags & 1) {
      const present = reader.u8();
      if (present & 1) header.metadata = reader.varint();
      if (present & 2) {
        reader.varint(); // sequence number
        reader.varint(); // capture thread
        reader.varint(); // processor
      }
      if (present & 4) header.thread = reader.varint();
      if (present & 8) reader.varint(); // stack
      header.timestamp = BigInt.asUintN(64, header.timestamp + reader.varbig());
      if (present & 16) reader.skip(16); // activity id
      if (present & 32) reader.skip(16); // related activity id
      if (present & 128) header.size = reader.varint();
      visit(header, reader.sub(header.size));
    } else {
      const blob = reader.sub(reader.i32());
      header.metadata = blob.i32() & 0x7fffffff;
      blob.i32(); // sequence number
      header.thread = blob.i64();
      blob.skip(16); // capture thread, processor, stack
      header.timestamp = blob.big64();
      blob.skip(32); // activity ids
      header.size = blob.i32();
      visit(header, blob.sub(header.size));
      reader.align();
    }
  }
}

/**
 * Reads a .nettrace file: the events of `providers` (names compared without case) in time order, at most `limit` of them.
 * Throws for another format; a trace cut short keeps the events read so far (`incomplete`).
 */
export function readNetTrace(data: Buffer, providers: readonly string[], limit = 500000): NetTrace {
  if (data.length < 8 || data.toString('latin1', 0, 8) !== 'Nettrace') throw new Error(l10n.t('This file is not an EventPipe trace (.nettrace).'));
  const reader = new Reader(data, 8, data.length);
  const wanted = new Set(providers.map(p => p.toLowerCase()));
  // Metadata by id; null for the events of other providers.
  const metadata = new Map<number, Metadata | null>();
  const events: TraceEvent[] = [];
  let truncated = 0;
  let incomplete = false;
  let trace: { pid: number; pointerSize: number; start: Date; qpc: bigint; frequency: number } | undefined;
  let last = 0;
  try {
    if (reader.text() !== '!FastSerialization.1') throw new FormatError('header');
    for (;;) {
      const tag = reader.u8();
      if (tag === nullReference) break;
      if (tag !== beginObject || reader.u8() !== beginObject || reader.u8() !== nullReference) throw new FormatError('object');
      reader.i32(); // version
      const minimum = reader.i32();
      const name = reader.text();
      if (reader.u8() !== endObject) throw new FormatError('type');
      if (name === 'Trace') {
        if (minimum > 4) throw new Error(l10n.t('This trace uses version {0} of the NetTrace format, which is not supported.', minimum));
        const [year, month, , day, hour, minute, second, millisecond] = Array.from({ length: 8 }, () => reader.i16());
        const qpc = reader.big64();
        const frequency = reader.i64();
        const pointerSize = reader.i32();
        const pid = reader.i32();
        reader.skip(8); // processors, expected sampling rate
        trace = { pid, pointerSize, start: new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond)), qpc, frequency };
      } else {
        const size = reader.i32();
        reader.align();
        const block = reader.sub(size);
        const current = trace;
        if (!current) throw new FormatError('no Trace object');
        if (name === 'MetadataBlock') {
          readBlock(block, (_header, payload) => {
            const record = readMetadata(payload);
            metadata.set(record.key, wanted.has(record.provider.toLowerCase()) ? record : null);
          });
        } else if (name === 'EventBlock') {
          readBlock(block, (header, payload) => {
            const time = Number(BigInt.asIntN(64, header.timestamp - current.qpc)) * 1000 / current.frequency;
            if (time > last) last = time;
            const record = metadata.get(header.metadata);
            if (!record) return;
            if (events.length >= limit) {
              truncated++;
              return;
            }
            let values: Record<string, unknown> = {};
            try {
              values = readPayload(payload, record.fields);
            } catch (error) {
              if (!(error instanceof FormatError)) throw error;
            }
            events.push({ provider: record.provider, id: record.id, name: record.name, thread: header.thread, time, payload: values });
          });
        }
      }
      if (reader.u8() !== endObject) throw new FormatError('end of object');
    }
  } catch (error) {
    if (!(error instanceof FormatError)) throw error;
    if (!trace) throw new Error(l10n.t('This file is not an EventPipe trace (.nettrace).'), { cause: error });
    incomplete = true;
  }
  if (!trace) throw new Error(l10n.t('This file is not an EventPipe trace (.nettrace).'));
  // Threads buffer their events: the file is sorted only between sequence points.
  events.sort((a, b) => a.time - b.time);
  return { pid: trace.pid, pointerSize: trace.pointerSize, start: trace.start, duration: last, events, truncated, incomplete };
}
