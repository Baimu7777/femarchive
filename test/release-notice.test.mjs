import test from 'node:test';
import assert from 'node:assert/strict';
import {shouldShow,markShown} from '../static/js/release-notice.js';
test('release notice is once per browser and release, independent from notification state',()=>{
  const values=new Map([['unread','2']]);
  const storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)};
  assert.equal(shouldShow(storage,'first',''),true);
  assert.equal(shouldShow(storage,'first','#report-1'),false);
  markShown(storage,'first');
  assert.equal(shouldShow(storage,'first',''),false);
  assert.equal(shouldShow(storage,'second',''),true);
  assert.equal(values.get('unread'),'2');
});
