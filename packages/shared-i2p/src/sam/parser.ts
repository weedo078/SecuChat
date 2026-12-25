/**
 * Zeilengetreuer Byte-Parser (T010) — i2pd sendet ausschließlich `\n`,
 * der Parser ist tolerant gegen `\r\n` (Spec 001 Edge Cases) und hält
 * Teilzeilen über TCP-Segmentgrenzen (Split) sowie zusammengeführte
 * Zeilen (Merge) in beliebigen Chunk-Grenzen korrekt.
 */

import type { Bytes } from '../adapters/contract.js';

const DEFAULT_MAX_LINE_BYTES = 1 * 1024 * 1024; // 1 MiB — OpenPGP-armored payloads are far below this

export class LineTooLongError extends Error {
  constructor(maxBytes: number) {
    super(`SAM line exceeds ${maxBytes} bytes`);
    this.name = 'LineTooLongError';
  }
}

const decoder = /* @__PURE__ */ new TextDecoder();

export interface LineParserOptions {
  /** Hard cap for a single line; protects against unbounded router output. */
  maxLineBytes?: number;
}

export class LineParser {
  private buf: Bytes = new Uint8Array(0);
  private readonly maxLineBytes: number;

  constructor(opts: LineParserOptions = {}) {
    this.maxLineBytes = opts.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  }

  /** Feed one network chunk; returns all complete lines (without terminator). */
  push(chunk: Bytes): string[] {
    const lines: string[] = [];
    this.buf = concat(this.buf, chunk);
    let start = 0;
    for (;;) {
      const lf = indexOfLf(this.buf, start);
      if (lf < 0) break;
      let end = lf;
      // tolerant against \r\n
      if (end > start && this.buf[end - 1] === 0x0d) end--;
      if (lf - start > this.maxLineBytes) {
        this.reset();
        throw new LineTooLongError(this.maxLineBytes);
      }
      lines.push(decoder.decode(this.buf.subarray(start, end)));
      start = lf + 1;
    }
    if (start > 0) this.buf = this.buf.subarray(start);
    if (this.buf.length > this.maxLineBytes) {
      this.reset();
      throw new LineTooLongError(this.maxLineBytes);
    }
    return lines;
  }

  /**
   * Bytes received after the last complete line (a pending partial line).
   * Needed when switching a SAM stream socket from "read first STATUS line"
   * to raw data mode without losing in-flight bytes.
   */
  drainBuffered(): Bytes {
    const out = this.buf.slice(0);
    this.buf = new Uint8Array(0);
    return out;
  }

  /** Unconsumed partial line at EOF, if any. */
  flush(): string | null {
    if (this.buf.length === 0) return null;
    const text = decoder.decode(this.buf).replace(/\r$/, '');
    this.buf = new Uint8Array(0);
    return text.length > 0 ? text : null;
  }

  reset(): void {
    this.buf = new Uint8Array(0);
  }

  get bufferedByteCount(): number {
    return this.buf.length;
  }
}

/** Encodes a line including its `\n` terminator (i2pd convention, never `\r\n`). */
export function encodeLine(line: string): Bytes {
  return new TextEncoder().encode(line + '\n');
}

function indexOfLf(buf: Bytes, from: number): number {
  for (let i = from; i < buf.length; i++) {
    if (buf[i] === 0x0a) return i;
  }
  return -1;
}

function concat(a: Bytes, b: Bytes): Bytes {
  if (a.length === 0) return b.slice();
  if (b.length === 0) return a.slice();
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
