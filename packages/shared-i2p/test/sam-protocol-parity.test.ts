/**
 * Protokoll-Paritaet mit echtem i2pd (Spec 003, US1-1) — die Antwortformate
 * stammen aus i2pd 2.59.0, libi2pd_client/SAM.h:
 *   HELLO REPLY RESULT=OK VERSION=%s
 *   SESSION STATUS RESULT=OK DESTINATION=%s
 *   DEST REPLY PUB=%s PRIV=%s      <-- OHNE RESULT=
 *   DEST REPLY RESULT=I2P_ERROR    <-- Fehlerfall
 *   NAMING REPLY RESULT=OK NAME=%s VALUE=%s
 *
 * Regression: der Mock-Router antwortete frueher mit "DEST REPLY RESULT=OK ..."
 * und "SESSION STATUS ... DEST=..." — der Client war dadurch auf die
 * Mock-Formate geeicht und scheiterte am echten Router (Spec 003: genau
 * dieser Interop-Bug ist der Zweck des Nachweises).
 */
import { describe, expect, it } from 'vitest';
import { ControlChannel, destGenerate, sessionCreate } from '../src/sam/session.js';
import { connectOverSocket } from '../src/sam/stream.js';
import { SamError } from '../src/sam/types.js';
import type { Bytes, DuplexSocket } from '../src/adapters/contract.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Minimaler DuplexSocket: beantwortet jede Anfrage mit einer festen Zeile. */
function scriptedControl(replies: Record<string, string>): DuplexSocket {
  let dataListener: ((chunk: Bytes) => void) | null = null;
  return {
    write(data) {
      const line = typeof data === 'string' ? data : decoder.decode(data);
      const key = Object.keys(replies).find((k) => line.startsWith(k));
      const reply = key ? replies[key] : 'SESSION STATUS RESULT=I2P_ERROR';
      setTimeout(() => dataListener?.(encoder.encode(reply + '\n')), 0);
    },
    end() {},
    destroy() {},
    onData(listener) {
      dataListener = listener;
      return () => {
        dataListener = null;
      };
    },
    onEnd() {
      return () => {};
    },
    onError() {
      return () => {};
    }
  };
}

/** Socket, der jede geschriebene Zeile aufzeichnet und nach Regeln antwortet. */
function recordingSocket(writes: string[], replyFor: (line: string) => string | null): DuplexSocket {
  let dataListener: ((chunk: Bytes) => void) | null = null;
  return {
    write(data) {
      const line = (typeof data === 'string' ? data : decoder.decode(data)).trim();
      writes.push(line);
      const reply = replyFor(line);
      if (reply !== null) setTimeout(() => dataListener?.(encoder.encode(reply + '\n')), 0);
    },
    end() {},
    destroy() {},
    onData(listener) {
      dataListener = listener;
      return () => {
        dataListener = null;
      };
    },
    onEnd() {
      return () => {};
    },
    onError() {
      return () => {};
    }
  };
}

describe('SAM-Protokoll-Paritaet mit i2pd 2.59', () => {
  it('akzeptiert DEST REPLY ohne RESULT= (i2pd-Standard)', async () => {
    const control = new ControlChannel(
      scriptedControl({ 'DEST GENERATE': 'DEST REPLY PUB=cHViLWtleQ== PRIV=cHJpdi1rZXk=' })
    );
    const dest = await destGenerate(control, { signatureType: '7' });
    expect(dest.pubB64).toBe('cHViLWtleQ==');
    expect(dest.privB64).toBe('cHJpdi1rZXk=');
  });

  it('meldet ein explizites RESULT=I2P_ERROR als Fehler', async () => {
    const control = new ControlChannel(
      scriptedControl({ 'DEST GENERATE': 'DEST REPLY RESULT=I2P_ERROR' })
    );
    await expect(destGenerate(control)).rejects.toBeInstanceOf(SamError);
  });

  it('liest die Session-Destination aus DESTINATION= (i2pd) und DEST= (Legacy)', async () => {
    const viaDestination = new ControlChannel(
      scriptedControl({ 'SESSION CREATE': 'SESSION STATUS RESULT=OK DESTINATION=cHViLWtleQ==' })
    );
    const a = await sessionCreate(viaDestination, { id: 'a', destPrivB64: 'cHJpdi1rZXk=' });
    expect(a.destB64).toBe('cHViLWtleQ==');

    const viaDest = new ControlChannel(
      scriptedControl({ 'SESSION CREATE': 'SESSION STATUS RESULT=OK DEST=cHViLWtleQ==' })
    );
    const b = await sessionCreate(viaDest, { id: 'b', destPrivB64: 'cHJpdi1rZXk=' });
    expect(b.destB64).toBe('cHViLWtleQ==');
  });

  it('sendet auf jedem Stream-Socket zuerst HELLO VERSION (i2pd verlangt ihn pro Socket)', async () => {
    const writes: string[] = [];
    const socket = recordingSocket(writes, (line) =>
      line.startsWith('HELLO VERSION')
        ? 'HELLO REPLY RESULT=OK VERSION=3.1'
        : line.startsWith('STREAM CONNECT')
          ? 'STREAM STATUS RESULT=OK'
          : null
    );
    await connectOverSocket(socket, 'sess-1', 'ZGVzdC1iNjQ=', 1000);
    expect(writes[0]).toBe('HELLO VERSION MIN=3.0 MAX=3.1');
    expect(writes[1].startsWith('STREAM CONNECT')).toBe(true);
  });

  it('nutzt bei SESSION STATUS den oeffentlichen Schluessel statt der privaten Keys', async () => {
    // i2pd: "SESSION STATUS RESULT=OK DESTINATION=<private Keys>" (SAM.cpp:516)
    const control = new ControlChannel(
      scriptedControl({ 'SESSION CREATE': 'SESSION STATUS RESULT=OK DESTINATION=cHJpdi1rZXk=' })
    );
    const status = await sessionCreate(control, {
      id: 'a',
      destPrivB64: 'cHJpdi1rZXk=',
      destPubB64: 'cHViLWtleQ=='
    });
    expect(status.destB64).toBe('cHViLWtleQ==');
  });
});
