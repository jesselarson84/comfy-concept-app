// Kid mode: a video is hidden only when 2 of its frames score 0.5+; pictures keep the 0.3 rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeScores } from '../../server/kidsafe.js';

test('one hot frame no longer hides a video; two do; pictures stay at 0.3', () => {
  assert.equal(judgeScores([0.01, 0.997, 0.02, 0.01, 0.0, 0.0, 0.01, 0.0], true).ok, true);
  assert.equal(judgeScores([0.52, 0.4, 0.1, 0.0], true).ok, true);
  assert.equal(judgeScores([0.6, 0.55, 0.1], true).ok, false);
  assert.equal(judgeScores([0.4], false).ok, false);
  assert.equal(judgeScores([0.29], false).ok, true);
  assert.equal(judgeScores([0.9], true).ok, false, 'a single frame is judged like a picture');
  assert.equal(judgeScores([0.9, 0.1], true).score, 0.9);
});
