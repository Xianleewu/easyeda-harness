import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewBoardDestination,checkAssemblyPair} from './review_board.mjs';
import {proposedFootprintRequests} from './commercial_judge.mjs';

test('proposed footprints require an editor lookup, cannot inject a verification result',()=>{
 const id='a'.repeat(16);
 assert.deepEqual(proposedFootprintRequests([id,id]),[{footprintUuid:id}]);
 assert.throws(()=>proposedFootprintRequests([{footprintUuid:id,verified:true}]),/UUID/);
});

test('review import is restricted to a disjoint board inside the already bound project',()=>{
 const id=n=>String(n).repeat(16);
 const plan={board:'review A',team:id(1)+id(2),project:id(2)+id(3)};
 const ctx={document:{parentProjectUuid:plan.project},state:{tokenCoverage:{complete:true},drc:{verified:true}}};
 const before=new Map();
 const docs=new Map(['BOARD','SCH','PCB','SCH_PAGE'].map((type,i)=>[id(i),{
   type,uuid:id(i),meta:{title:i?type:plan.board,board:id(0),schematic:id(1)}}]));
 const check=()=>reviewBoardDestination(plan,ctx,before,docs);
 assert.deepEqual(check(),{operation:'Existing Project',existingProjectUuid:plan.project});
 before.set(id(3),docs.get(id(3)));
 assert.throws(check,/identity/);
 before.clear();before.set(id(4),docs.get(id(0)));
 assert.throws(check,/Repeated/);
 before.clear();docs.get(id(3)).meta.schematic=id(5);
 assert.throws(check,/isolated/);
 ctx.document.parentProjectUuid=id(4)+id(4);
 assert.throws(check,/Unbound/);
});

test('review requires identical populations, stuffing options and actual pad nets',()=>{
 const sch={one:{props:{Designator:'P1',Footprint:'a','Add into BOM':'no'},pinInfoMap:{1:{net:'a'}}}};
 const board=structuredClone(sch);
 const snapshot={components:[{ref:'P1',footprint:{uuid:'a'},pads:[{number:'1',net:'a',x:1,y:2}]}]};
 const check=()=>checkAssemblyPair(sch,board,snapshot);
 check();
 board.one.props['Add into BOM']='yes';
 assert.throws(check,/Assembly mismatch/);
 board.one.props['Add into BOM']='no';
 snapshot.components[0].pads[0].net='b';
 assert.throws(check,/at 1,2/);
 snapshot.components[0].pads[0].number='2';
 assert.throws(check,/Pin coverage/);
 delete board.one;
 assert.throws(check,/identities/);
});
