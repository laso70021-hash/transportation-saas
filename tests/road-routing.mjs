import assert from 'node:assert/strict';
import {coordinate,requestRoadRoute,km,travelTime} from '../src/lib/roadRouting.ts';
assert.deepEqual(coordinate(-6.8,39.2),[39.2,-6.8]);
assert.equal(coordinate(null,null),null);assert.equal(coordinate(91,0),null);assert.equal(coordinate(0,Infinity),null);
const signal=new AbortController().signal;
const original=globalThis.fetch;
try {
 const road={distance:3000,duration:360,geometry:{type:'LineString',coordinates:[[39.2,-6.8],[39.21,-6.79],[39.23,-6.78]]},legs:[{steps:[{name:'Road',distance:3000,maneuver:{type:'turn',modifier:'left'}}]}]};
 globalThis.fetch=async(url,opts)=>{assert.match(url.pathname,/\/route\/v1\/driving\/39.2,-6.8;39.23,-6.78/);assert.equal(url.searchParams.get('geometries'),'geojson');assert.equal(opts.credentials,'omit');assert.equal(opts.signal,signal);return {ok:true,json:async()=>({code:'Ok',routes:[road]})}};
 assert.deepEqual(await requestRoadRoute('https://routing.example.test',[[39.2,-6.8],[39.23,-6.78]],signal),road);
 await assert.rejects(()=>requestRoadRoute('http://routing.example.test',[[39.2,-6.8],[39.23,-6.78]],signal),/HTTPS/);
 await assert.rejects(()=>requestRoadRoute('https://routing.example.test',[[0,91],[1,1]],signal),/Valid route/);
 globalThis.fetch=async()=>({ok:true,json:async()=>({code:'NoRoute',routes:[]})});await assert.rejects(()=>requestRoadRoute('https://routing.example.test',[[0,0],[1,1]],signal),/No valid road route/);
 globalThis.fetch=async()=>({ok:false,status:503});await assert.rejects(()=>requestRoadRoute('https://routing.example.test',[[0,0],[1,1]],signal),/503/);
 assert.equal(km(3000),'3 km');assert.equal(travelTime(360),'0h 6m');
 console.log('PASS road routing validation, road geometry, invalid coordinates, no-route and service errors (mock service)');
}finally{globalThis.fetch=original}
