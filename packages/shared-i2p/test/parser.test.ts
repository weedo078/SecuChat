/**
 * T010 — Parser-Unit-Tests: Zeilentreue über Segmentgrenzen, \r\n-Toleranz,
 * Merge/Split, Oversize-Schutz.
 */

import { describe, expect, it } from 'vitest';
import { LineParser, LineTooLongError, encodeLine } from '../src/sam/parser.js';

const enc = (s: string) => new TextEncoder().encode(s);

describe('LineParser (T010)', () => {
  it('single line in one chunk', () => {
    const parser = new LineParser();
    expect(parser.push(enc('HELLO REPLY RESULT=OK VERSION=3.1\n'))).toEqual([
      'HELLO REPLY RESULT=OK VERSION=3.1'
    ]);
  });

  it('split line across segments (TCP-Segmentgrenze)', () => {
    const parser = new LineParser();
    expect(parser.push(enc('HELLO REPLY RES'))).toEqual([]);
    expect(parser.push(enc('ULT=OK VER'))).toEqual([]);
    expect(parser.push(enc('SION=3.1\n'))).toEqual(['HELLO REPLY RESULT=OK VERSION=3.1']);
  });

  it('merged lines in one chunk', () => {
    const parser = new LineParser();
    const chunk = new Uint8Array([...enc('a=1\n'), ...enc('b=2\n'), ...enc('c=3\n')]);
    expect(parser.push(chunk)).toEqual(['a=1', 'b=2', 'c=3']);
  });

  it('tolerates \\r\\n line endings', () => {
    const parser = new LineParser();
    expect(parser.push(enc('STREAM STATUS RESULT=OK\r\n'))).toEqual(['STREAM STATUS RESULT=OK']);
  });

  it('tolerates mixed \\n and \\r\\n', () => {
    const parser = new LineParser();
    expect(parser.push(enc('one\r\ntwo\nthree\r\n'))).toEqual(['one', 'two', 'three']);
  });

  it('multi-byte UTF-8 split across chunks stays intact', () => {
    const parser = new LineParser();
    const text = 'grüßeäöü\n';
    const bytes = enc(text);
    expect(parser.push(bytes.subarray(0, 4))).toEqual([]);
    expect(parser.push(bytes.subarray(4))).toEqual([text.slice(0, -1)]);
  });

  it('flush returns pending partial line at EOF', () => {
    const parser = new LineParser();
    parser.push(enc('partial-without-newline'));
    expect(parser.flush()).toBe('partial-without-newline');
    expect(parser.flush()).toBeNull();
  });

  it('throws LineTooLongError on oversized lines', () => {
    const parser = new LineParser({ maxLineBytes: 16 });
    expect(() => parser.push(enc('x'.repeat(32) + '\n'))).toThrow(LineTooLongError);
  });

  it('throws LineTooLongError when buffering exceeds the cap without LF', () => {
    const parser = new LineParser({ maxLineBytes: 8 });
    expect(() => parser.push(enc('y'.repeat(20)))).toThrow(LineTooLongError);
  });

  it('encodeLine uses \\n only (i2pd convention)', () => {
    const bytes = encodeLine('SESSION CREATE STYLE=STREAM');
    expect(bytes[bytes.length - 1]).toBe(0x0a);
    expect(new TextDecoder().decode(bytes).endsWith('\r')).toBe(false);
  });
});
