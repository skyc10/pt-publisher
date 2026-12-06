import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { request } from '../src/core/http.js';

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('POST 默认不重试：5xx 只请求一次', async () => {
  let count = 0;
  const { server, port } = await listen((req, res) => {
    req.resume();
    count += 1;
    res.statusCode = count === 1 ? 500 : 200;
    res.end('ok');
  });
  try {
    const response = await request(`http://127.0.0.1:${port}/post`, {
      method: 'POST',
      body: 'x',
      retries: 2,
      timeoutMs: 2000,
    });
    assert.equal(response.status, 500);
    assert.equal(count, 1);
  } finally {
    await close(server);
  }
});

test('GET 默认重试：5xx 后成功', async () => {
  let count = 0;
  const { server, port } = await listen((req, res) => {
    count += 1;
    res.statusCode = count === 1 ? 500 : 200;
    res.end('ok');
  });
  try {
    const response = await request(`http://127.0.0.1:${port}/get`, { retries: 2, timeoutMs: 2000 });
    assert.equal(response.status, 200);
    assert.equal(count, 2);
  } finally {
    await close(server);
  }
});

test('POST 显式 retryOnPost=true 才重试', async () => {
  let count = 0;
  const { server, port } = await listen((req, res) => {
    req.resume();
    count += 1;
    res.statusCode = count === 1 ? 500 : 200;
    res.end('ok');
  });
  try {
    const response = await request(`http://127.0.0.1:${port}/post-retry`, {
      method: 'POST',
      body: 'x',
      retries: 2,
      retryOnPost: true,
      timeoutMs: 2000,
    });
    assert.equal(response.status, 200);
    assert.equal(count, 2);
  } finally {
    await close(server);
  }
});
