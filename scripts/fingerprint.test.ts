import test from 'node:test';
import assert from 'node:assert/strict';
import {scoringFingerprint as fingerprint} from '../lib/material-analysis-cache';
test('identical score input across transport line endings',()=>{
  assert.equal(fingerprint('  A\r\nB '),fingerprint('A\nB'));
  assert.notEqual(fingerprint('1 2'),fingerprint('12'));
  assert.notEqual(fingerprint('sample','v1'),fingerprint('sample','v2'));
});
