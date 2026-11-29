// Projection arithmetic can put a point on either side of an exact cell edge.
const pixelEpsilon=1e-7;

function representative(entries){
  const [first,second]=entries;
  if(!second)return first;
  // Both points are always equidistant from their midpoint.
  if(entries.length===2)return first.point.id<second.point.id?first:second;

  // Work relative to a member so panning does not enter the centroid sum.
  let dx=0,dy=0;
  for(const p of entries){dx+=p.x-first.x;dy+=p.y-first.y;}
  dx/=entries.length;dy/=entries.length;
  const distances=entries.map(p=>Math.hypot(p.x-first.x-dx,p.y-first.y-dy));
  let minimum=Infinity;
  for(const distance of distances)minimum=Math.min(minimum,distance);
  let nearest;
  for(let i=0;i<entries.length;i++){
    const p=entries[i];
    if(distances[i]<=minimum+pixelEpsilon&&(!nearest||p.point.id<nearest.point.id))nearest=p;
  }
  return nearest;
}

// The origin is a fixed world point projected into the current viewport.
// Keep screen positions for rendering and hit testing, grid offsets for grouping.
export function clusterScreenPoints(projected,cellSize,origin={x:0,y:0}){
  const cells=new Map();
  for(const entry of projected){
    const col=Math.floor((entry.x-origin.x+pixelEpsilon)/cellSize);
    const row=Math.floor((entry.y-origin.y+pixelEpsilon)/cellSize);
    const key=`${col}:${row}`;
    if(!cells.has(key))cells.set(key,[]);cells.get(key).push(entry);
  }
  return [...cells.values()].map(entries=>{
    const nearest=representative(entries);
    return {point:nearest.point,x:nearest.x,y:nearest.y,members:entries.map(e=>e.point)};
  });
}
