export type Coordinate=[number,number];
export function coordinate(lat:unknown,lng:unknown):Coordinate|null{return typeof lat==='number'&&typeof lng==='number'&&Number.isFinite(lat)&&Number.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180?[lng,lat]:null}
export type RouteResult={distance:number;duration:number;geometry:{type:'LineString';coordinates:Coordinate[]};legs:{steps:{name:string;distance:number;maneuver:{type:string;modifier?:string}}[]}[]};
export async function requestRoadRoute(base:string,points:Coordinate[],signal:AbortSignal):Promise<RouteResult>{
 const endpoint=new URL(base);if(endpoint.protocol!=='https:'&&!(endpoint.protocol==='http:'&&['localhost','127.0.0.1'].includes(endpoint.hostname)))throw Error('Routing service must use HTTPS.');
 if(points.length<2||points.some(p=>!coordinate(p[1],p[0])))throw Error('Valid route endpoints are required.');
 endpoint.pathname=endpoint.pathname.replace(/\/$/,'')+'/route/v1/driving/'+points.map(p=>p.join(',')).join(';');endpoint.search='overview=full&geometries=geojson&steps=true';
 const response=await fetch(endpoint,{signal,credentials:'omit',referrerPolicy:'no-referrer'});if(!response.ok)throw Error('Road routing service returned '+response.status);const payload=await response.json();const route=payload.routes?.[0];if(payload.code!=='Ok'||!route||!Number.isFinite(route.distance)||!Number.isFinite(route.duration)||route.geometry?.type!=='LineString'||!Array.isArray(route.geometry.coordinates)||route.geometry.coordinates.length<2||route.geometry.coordinates.some((p:Coordinate)=>!coordinate(p[1],p[0])))throw Error('No valid road route returned by the routing service.');return route;
}
export const km=(m:number)=>`${(m/1000).toLocaleString(undefined,{maximumFractionDigits:1})} km`;
export const travelTime=(s:number)=>`${Math.floor(Math.round(s/60)/60)}h ${Math.round(s/60)%60}m`;
