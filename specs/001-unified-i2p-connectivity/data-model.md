# Data Model: 001-unified-i2p-connectivity

## Wire-Format (NDJSON, `\n`-terminiert, UTF-8)

Envelope: `{ "v": 1, "type": "hello"|"msg"|"ack"|"ping"|"pong", "id": "<uuid>", "ts": <epoch-ms>, "body": "<string>" }`

- `hello`: body = `{ appVersion, platform }`
- `msg`: body = OpenPGP-armored Ciphertext (ASCII)
- `ack`: id = `msg.id` des bestätigten Envelopes, body = `""`
- `ping`/`pong`: id = Nonce

## SAM-Sequenz (Kontrollkanal 127.0.0.1:7656)

```
C: HELLO VERSION MIN=3.0 MAX=3.1            R: HELLO REPLY RESULT=OK VERSION=3.1
C: DEST GENERATE SIGNATURE_TYPE=7           R: DEST REPLY PUB=… PRIV=…   (einmalig; PRIV verschlüsselt persistieren)
C: SESSION CREATE STYLE=STREAM ID=securechat DESTINATION=<priv-b64> i2cp.leaseSetEncType=6,4
                                            R: SESSION STATUS RESULT=OK DEST=…
C: NAMING LOOKUP NAME=<b32>                 R: NAMING REPLY RESULT=OK VALUE=<dest-b64>
C: STREAM CONNECT ID=securechat DESTINATION=<dest-b64>   R: STREAM STATUS RESULT=OK
Inbound: Router öffnet lokalen Listener; pro Peer-Verbindung STREAM ACCEPTED/CONNECTED …
Daten: rohe Bytes im Stream = NDJSON-Envelopes; Ende: STREAM CLOSED
```

- Nach `SESSION CREATE` sofort `publishLeaseSet()` (i2pd published die LeaseSet sonst erst beim ersten CONNECT — passive Peers bleiben unsichtbar).

## Entities (logisch, kein DB-Schema)

- **SamSession** `{ id, destB64, privB64(encrypted), status: initializing|ready|reconnecting|offline }`
- **SamStream** `{ streamId, peerB32, direction: in|out, state }`
- **Contact** `{ b32, destB64, pgpFingerprint, displayName, lastSeen }`
- **Message** `{ id, contactB32, direction, envelope, state: queued|sent|acked|failed, attempts, lastError }`
- **OutboxItem** = Message mit state `queued|failed` (Replay-Kandidat)

## Zustandsübergänge (Reconnect)

```
offline → (TCP ok) → initializing → (SESSION STATUS OK + publishLeaseSet) → ready
ready   → (socket error) → reconnecting → (Backoff ≤ 60 s) → initializing
msg: queued → sent (Bytes geschrieben) → acked (Ack-Echo) | failed → Outbox-Replay (genau einmal je msg.id)
```
