const test = require('node:test');
const assert = require('node:assert/strict');
const {validateBackup} = require('../assets/shadowing-app.js');
const lesson = {id:'song', lines:[{id:'a',words:[{}]},{id:'b',words:[{},{}]}]};
test('backup rejects different songs, foreign ids, malformed timing and word positions', () => {
  const base = {schemaVersion:1,lessonId:'song',practiced:['a'],stars:['b'],words:['b:1'],edits:{a:{zh:'譯文',start:1,end:2,timingVerified:true}}};
  assert.equal(validateBackup(base,lesson).lessonId,'song');
  for(const bad of [{...base,lessonId:'other'},{...base,stars:['foreign']},{...base,words:['b:9']},{...base,edits:{a:{zh:'ok',start:2,end:1,timingVerified:true}}}]) assert.throws(()=>validateBackup(bad,lesson));
});
