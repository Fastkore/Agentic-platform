import test from 'node:test';
import assert from 'node:assert/strict';
import { codeFile, hasCodeBlock, nativeActivity, toolActivity } from '../server/code-activity.js';

test('code evidence separates files, quotations and attempts from confirmed execution', () => {
  assert.ok(codeFile('output/cost.PY'));
  assert.equal(codeFile('output/cost.xlsx'),false);
  assert.ok(hasCodeBlock('Пример\n```python\nprint(7)\n```'));
  assert.equal(hasCodeBlock('Я запустил тесты.'),false);
  assert.equal(toolActivity('workspace_office',{program:'fk-office'},true,false),undefined);
  assert.equal(toolActivity('workspace_office',{program:'python'},false,false)?.action,'code.blocked');
  assert.equal(toolActivity('workspace_office',{program:'python'},false,true)?.action,'code.attempted');
  assert.equal(nativeActivity({type:'commandExecution',exitCode:1})?.action,'code.executed');
  assert.equal(nativeActivity({type:'commandExecution',status:'declined'})?.action,'code.attempted');
  assert.equal(nativeActivity({type:'fileChange',status:'completed',changes:[{path:'example.py',kind:{type:'delete'}}]}),undefined);
});
