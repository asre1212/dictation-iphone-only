import test from 'node:test';
import assert from 'node:assert/strict';
import {autoBackupPreferences} from '../src/backup.js';

test('Auto Backup explicitly excludes transcript, audio and unknown properties',()=>{
  const safe=autoBackupPreferences({model:'tiny',format:true,vocabulary:'term',transcript:'private',audio:'private'});
  assert.deepEqual(safe,{model:'tiny',format:true,vocabulary:'term'});
  assert.throws(()=>autoBackupPreferences({model:'invalid',format:true,vocabulary:'term'}));
});
