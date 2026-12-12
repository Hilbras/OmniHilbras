import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProviderRegistry } from '../src/manifests/index.ts';
import { cosyHeaders, deriveMachineId } from '../src/qoder/cosy.ts';
import { qoderEncodeBody } from '../src/qoder/encoding.ts';

test('Qoder body encoding keeps the base64 length and maps the custom alphabet', () => {
  const source = '{"messages":[{"role":"user","content":"hello"}]}';
  const encoded = qoderEncodeBody(source);
  assert.equal(encoded.length, Buffer.from(source, 'utf8').toString('base64').length);
  assert.notEqual(encoded, Buffer.from(source, 'utf8').toString('base64'));
  assert.equal(encoded.includes('A'), false);
});

test('Qoder COSY headers sign the exact body bytes', () => {
  const body = Buffer.from('encoded-body', 'latin1');
  const headers = cosyHeaders(body, 'https://api2.qoder.sh/algo/api/v2/model/list', {
    userId: 'user-1',
    authToken: 'jt-token',
  });
  assert.match(headers.Authorization ?? '', /^Bearer COSY\./);
  assert.equal(headers['Cosy-User'] ?? '', 'user-1');
  assert.equal(headers['Cosy-Bodylength'] ?? '', String(body.length));
  assert.equal(headers['Cosy-Sigpath'] ?? '', '/api/v2/model/list');
  assert.equal(headers['Cosy-Machineid'], headers['Cosy-Machinetoken'] ?? '');
  assert.equal(headers['Cosy-Machineid'], deriveMachineId('user-1'));
});

test('Qoder is a registered api-key provider with the qoder wire', () => {
  const qoder = createProviderRegistry().get('qoder');
  assert.ok(qoder);
  assert.equal(qoder.wire, 'qoder');
  assert.equal(qoder.group, 'api-key');
  assert.ok(qoder.models.some((model) => model.id === 'auto'));
});
