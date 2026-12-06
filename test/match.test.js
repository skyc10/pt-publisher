import test from 'node:test';
import assert from 'node:assert/strict';
import { pickMatch, rankCandidates, similarity } from '../src/core/match.js';

test('相似度：完全相同为 1，无关标题很低', () => {
  assert.equal(similarity('Test.Show', 'Test.Show'), 1);
  assert.ok(similarity('Alpha Beta', 'Gamma Delta') < 0.3);
  assert.ok(similarity('Test.Show.2024', 'Test.Show.2024.1080p') >= 0.9);
});

test('pickMatch：精确字节数给出 exact', () => {
  const match = pickMatch([{ id: '1', title: 'Test.Show', size: 100 }], 'Test.Show', 100);
  assert.equal(match.confidence, 'exact');
  assert.equal(match.hit.id, '1');
});

test('pickMatch：片名相似但大小无法核对时只给 probable', () => {
  const match = pickMatch([{ id: '1', title: 'Test.Show' }], 'Test.Show', 100);
  assert.equal(match.confidence, 'probable');
});

test('pickMatch：完全不像的候选不返回', () => {
  assert.equal(pickMatch([{ id: '1', title: 'Completely.Different' }], 'Test.Show', 100), undefined);
});

test('rankCandidates 按相似度降序', () => {
  const ranked = rankCandidates(
    [
      { id: '1', title: 'Other.Show' },
      { id: '2', title: 'Test.Show.2024' },
    ],
    'Test.Show.2024',
    100,
  );
  assert.equal(ranked[0].hit.id, '2');
});
