#!/usr/bin/env node
// Turns the connector URL Poki shows (https://<relay host>/v1/<label>/<secret>/mcp) into the entry the
// service keeps: the phone's label and the secret's SHA-256, never the secret. Reads the URL from stdin
// so it lands in no shell history or chat:   pbpaste | node connector-entry.mjs tianyi
import {parseConnectorURL} from './lib/poki-relay.mjs';

const owner = process.argv[2];
if (!owner) throw Error('Usage: node connector-entry.mjs <owner>   (connector URL on stdin)');
let text = '';
for await (const chunk of process.stdin) text += chunk;
const connector = parseConnectorURL(text.trim());
if (!connector) throw Error('Not a Poki connector URL');
// The relay host is not secret: shown so it can be checked against the relay the phone should dial.
process.stderr.write(`relay host: ${new URL(connector.origin).host}\n`);
process.stdout.write(`${JSON.stringify({phones: [{owner, label: connector.label, secretHash: connector.secretHash}]})}\n`);
