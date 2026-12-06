import test from 'node:test';
import assert from 'node:assert/strict';
import {createGlobalService} from '../netlify/functions/wrapped/global-stats.mjs';
test('global service includes imported popular snapshots for every mode',async()=>{
 const service=createGlobalService({fetchImpl:async()=>new Response('<div data-props="{&quot;scores&quot;:[]}"></div>')});
 for(const mode of ['osu','taiko','fruits','mania']){
  const result=await service(mode);assert.equal(result.statusCode,200);assert.equal(result.body.popularBeatmapsets.length,25);assert.equal(result.body.mode,mode);
 }
});
