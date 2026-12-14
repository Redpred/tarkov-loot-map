import test from 'node:test';
import assert from 'node:assert/strict';
import {bindFirstPersonDetailsWheel,overviewFrame,toolbarPopupSpace} from '../../site/atlas-layout.js';

function wheel(surface,deltaY,deltaMode=0,ctrlKey=false){
  const event=Object.assign(new Event('wheel',{cancelable:true}),{deltaY,deltaMode,ctrlKey});
  surface.dispatchEvent(event);return event;
}

test('first-person wheel scrolls details in pixels, lines and pages, respecting both ends',()=>{
  const surface=new EventTarget(),details={hidden:false,clientHeight:400,scrollHeight:2000,scrollTop:0};
  const unbind=bindFirstPersonDetailsWheel({surface,details,isActive:()=>true});
  assert.equal(wheel(surface,120).defaultPrevented,true);assert.equal(details.scrollTop,120);
  wheel(surface,3,1);assert.equal(details.scrollTop,168);
  wheel(surface,1,2);assert.equal(details.scrollTop,568);
  wheel(surface,10000);assert.equal(details.scrollTop,1600);
  wheel(surface,-10000);assert.equal(details.scrollTop,0);
  unbind();assert.equal(wheel(surface,120).defaultPrevented,false);assert.equal(details.scrollTop,0);
});

test('ordinary map zoom, closed details, browser zoom and horizontal wheel are left untouched',()=>{
  const surface=new EventTarget(),details={hidden:false,clientHeight:400,scrollHeight:2000,scrollTop:100};let active=false;
  bindFirstPersonDetailsWheel({surface,details,isActive:()=>active});
  assert.equal(wheel(surface,120).defaultPrevented,false);assert.equal(details.scrollTop,100);
  active=true;details.hidden=true;assert.equal(wheel(surface,120).defaultPrevented,false);assert.equal(details.scrollTop,100);
  details.hidden=false;assert.equal(wheel(surface,120,0,true).defaultPrevented,false);
  assert.equal(wheel(surface,0).defaultPrevented,false);assert.equal(details.scrollTop,100);
  details.scrollHeight=200;wheel(surface,120);assert.equal(details.scrollTop,0);
});

test('overview uses available screen space and ignores obstructive compact sheets',()=>{
  assert.deepEqual(overviewFrame(1440,864,{left:352,right:24,top:138,bottom:100}),
    {width:1064,height:626,x:164,y:19});
  assert.deepEqual(overviewFrame(390,780,{left:370,top:224,bottom:84}),
    {width:390,height:472,x:0,y:70});
  assert.deepEqual(overviewFrame(844,326,{top:222,bottom:84}),
    {width:844,height:326,x:0,y:0});
});

test('floor and more menus use the space between the header and the actual toolbar',()=>{
  for(const [panel,header,tools,expected] of [
    [{top:0,bottom:764},{bottom:68},{top:674},{inset:90,room:606}],
    [{top:40,bottom:804},{bottom:108},{top:714},{inset:90,room:606}],
    [{top:0,bottom:780},{bottom:98},{top:706},{inset:74,room:608}],
    [{top:0,bottom:256},{bottom:98},{top:182},{inset:74,room:84}],
    [{top:40,bottom:340},{bottom:0},{top:265.5},{inset:75,room:225}]
  ])assert.deepEqual(toolbarPopupSpace(panel,header,tools),expected);
});
