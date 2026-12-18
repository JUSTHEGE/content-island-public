import test from 'node:test';
import assert from 'node:assert/strict';
import {canUseMaterialForRewrite} from '../lib/rewrite-material-access';

test('rewrite accepts the current team material and the current user personal material', () => {
  assert.equal(canUseMaterialForRewrite({departmentId:'team',ownerUserId:'other',personalVisible:false},'team','me'),true);
  assert.equal(canUseMaterialForRewrite({departmentId:null,ownerUserId:'me',personalVisible:true},'team','me'),true);
});

test('rewrite rejects other users personal materials and materials from other departments', () => {
  for (const material of [
    {departmentId:null,ownerUserId:'other',personalVisible:true},
    {departmentId:'other-team',ownerUserId:'other',personalVisible:false},
    {departmentId:'other-team',ownerUserId:'me',personalVisible:false},
    {departmentId:null,ownerUserId:'me',personalVisible:false},
    {departmentId:null,ownerUserId:null,personalVisible:true},
  ]) assert.equal(canUseMaterialForRewrite(material,'team','me'),false);
});
