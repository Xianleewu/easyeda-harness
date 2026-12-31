import {planVerticalDecoupling} from './source_vertical_decoupling.mjs';

// Compatibility entry for the supply-return category. Horizontal side-entry
// reconstruction previously contradicted the conventional decoupling grammar;
// use the same vertical bank constructor for inverted and horizontal shunts.
export function planDecouplingReturn(records,options={}){
 return planVerticalDecoupling(records,options);
}
