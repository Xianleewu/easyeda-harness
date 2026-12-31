import test from 'node:test';
import assert from 'node:assert/strict';
import {readInventory} from './bridge_windows.mjs';

test('editor serializes large geometry before array summarization',async()=>{
 const run=async code=>({result:await new Function('return (async()=>{'+code+'})()')()});
 const model=await readInventory('return {wires:Array.from({length:314},(_,i)=>({line:[i,0,i,1]}))}',{},run);
 assert.deepEqual(model.wires[313].line,[313,0,313,1]);
 await assert.rejects(readInventory('return [{__truncatedItems:114,total:314}]',{},run),/Truncated geometry/);
});
