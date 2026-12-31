#!/usr/bin/env node
// The official stdio entry starts the local service if needed.
import {withEditor,withEditorWorkflow} from '../engine/editor_mcp.mjs';
await withEditorWorkflow(()=>withEditor('gateway',async ({tools})=>{
  console.log('Gateway MCP ready ('+tools.length+' tools)');
}));
