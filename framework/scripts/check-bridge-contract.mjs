// Integration-test helper. Read the same OpenAPI document used to generate the clients.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from '@redocly/ajv/dist/2020.js';
import { load } from 'js-yaml';

const api = load(readFileSync(new URL('../../contracts/openapi.yaml', import.meta.url), 'utf8'));
const ajv = new Ajv({
  strictSchema: false,
  strictTypes: false,
  formats: {
    uuid: /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i,
    'date-time': value => Number.isFinite(Date.parse(value)),
  },
});
ajv.addSchema({ components: api.components }, 'bridge');

function dereference(value) {
  return value.$ref
    ? value.$ref
        .split('/')
        .slice(1)
        .reduce((parent, key) => parent[key], api)
    : value;
}

function check(schema, value, label, valid = true) {
  const validate = schema.$ref ? ajv.getSchema('bridge' + schema.$ref) : ajv.compile(schema);
  assert.equal(validate(value), valid, label + ' — ' + ajv.errorsText(validate.errors));
}

export function checkExamples() {
  for (const [path, methods] of Object.entries(api.paths)) {
    for (const operation of Object.values(methods)) {
      const messages = { ...operation.responses, request: operation.requestBody };
      for (const [kind, message] of Object.entries(messages)) {
        const media = message && dereference(message).content?.['application/json'];
        if (!media) continue;
        if (media.example !== undefined) check(media.schema, media.example, path + ' ' + kind);
        for (const [name, example] of Object.entries(media.examples ?? {})) {
          check(media.schema, example.value, path + ' ' + kind + ' ' + name);
        }
      }
    }
  }
}

export function checkEvent(name, data) {
  const stream = api.paths['/v1/events'].get.responses['200'].content['text/event-stream'];
  check({ $ref: '#/components/schemas/FeedEventName' }, name, 'SSE event');
  check(stream['x-event-data'], data, 'SSE ' + name);
}

export function checkExchange(path, body, headers, response, data) {
  const operation = api.paths[path]?.[body === undefined ? 'get' : 'post'];
  if (response.status === 404) {
    assert.equal(operation, undefined, path + ' is still documented');
    return;
  }
  assert.ok(operation, 'Undocumented operation ' + path);
  const label = path + ' ' + response.status;
  if (body !== undefined) {
    const schema = operation.requestBody.content['application/json'].schema;
    check(schema, body, path + ' request', data?.reason !== 'invalid_request');
  }
  for (const item of operation.parameters ?? []) {
    const parameter = dereference(item);
    // A missing or malformed lease is an intentional negative case.
    if (parameter.in === 'header' && data?.reason !== 'control_lost') {
      check(parameter.schema, headers[parameter.name], path + ' ' + parameter.name);
    }
  }
  assert.ok(operation.responses[response.status], 'Undocumented status ' + label);
  const reply = dereference(operation.responses[response.status]);
  if (!reply.content) return assert.equal(data, undefined, label + ' should have an empty body');
  const mediaType = response.headers.get('content-type')?.split(';')[0];
  assert.ok(reply.content[mediaType], 'Unexpected content type for ' + label);
  check(reply.content[mediaType].schema, data, label);
}
