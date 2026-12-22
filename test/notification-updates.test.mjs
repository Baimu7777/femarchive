import test from 'node:test';import assert from 'node:assert/strict';import {updatePublicState,safeNoticeURL} from '../static/js/notification-state.js';
const item=(id,kind='posts')=>({id,kind,title:'合成更新',url:`/${kind}/${id}/`,publishedAt:'2026-11-04T12:00:00Z'});
test('first visit sets baseline without historical unread',()=>{const state=updatePublicState(null,[item('1')],1);assert.deepEqual(state.known,['1']);assert.equal(state.items.length,0)});
test('all three update kinds notify and content edits do not duplicate',()=>{let s=updatePublicState(null,[item('1')],1);s=updatePublicState(s,[item('1'),item('2'),item('3','lexicon'),item('4','news')],2);assert.equal(s.items.length,3);s.items[0].read=true;s=updatePublicState(s,[item('1'),{...item('2'),title:'changed'},item('3','lexicon'),item('4','news')],3);assert.equal(s.items.length,3);assert.equal(s.items.filter(x=>x.read).length,1)});
test('unsafe jump urls excluded',()=>{for(const url of ['javascript:alert(1)','//evil.test/','/admin/','/posts/../secrets'])assert.equal(safeNoticeURL(url),null)});
test('damaged cached items cannot inject links or break updates',()=>{const s=updatePublicState({known:[],items:[null,{id:'evil',title:'bad',href:'//evil.test/'}]},[item('1')],1);assert.equal(s.items.length,1);assert.equal(s.items[0].id,'1')});

test('a newly tracked kind starts from a baseline instead of announcing its whole back catalogue',()=>{
  const legacy={known:['1'],items:[],checked:1};
  let s=updatePublicState(legacy,[item('1'),item('f1','figures'),item('f2','figures')],2);
  assert.equal(s.items.length,0);assert.ok(s.known.includes('f1')&&s.known.includes('f2'));assert.ok(s.kinds.includes('figures'));
  s=updatePublicState(s,[item('1'),item('f1','figures'),item('f2','figures'),item('f3','figures')],3);
  assert.equal(s.items.length,1);assert.equal(s.items[0].message,'新人物');assert.equal(safeNoticeURL(s.items[0].href),'/figures/f3/');
});

test('a moved item refreshes the label even for a partially migrated notification',()=>{
  const previous={known:['a','b'],items:['a','b'].map((id,i)=>({
    id,kind:i?'lexicon':'figures',message:'新人物',time:50+i,read:!i,href:'/'+(i?'lexicon':'figures')+'/'+id+'/'
  }))};
  const entries=[item('a','lexicon'),item('b','lexicon')];
  const revised=updatePublicState(previous,entries,120);
  assert.equal(revised.items.length,2);
  for(const old of previous.items){
    const current=revised.items.find(x=>x.id===old.id);
    assert.deepEqual(current,{...old,kind:'lexicon',message:'新词条',title:'合成更新',href:'/lexicon/'+old.id+'/'});
  }
  assert.deepEqual(updatePublicState(revised,entries,130).items,revised.items);
});
