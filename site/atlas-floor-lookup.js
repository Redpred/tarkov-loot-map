// Shared by the map and the offline loot search index.
export function floorLookup(reg,floors,w,h,heights,samples){
  const {xmin,xmax,zmin,zmax}=reg;
  function pixel(x, z) {
    const col = Math.floor((x-xmin)/(xmax-xmin)*w);
    const row = Math.floor((zmax-z)/(zmax-zmin)*h);
    return col>=0 && row>=0 && col<w && row<h ? row*w+col : -1;
  }
  function elevation(index, p) {
    if (p<0) return null;
    if(heights){const layer=heights[index],code=typeof layer==="function"?layer(p):layer?.[p];return code?reg.heightOrigin+(code-1)*.05:null;}
    const row = Math.floor(p/w) + Math.floor(index/2)*h;
    const offset = row*w*2 + (index%2)*w + p%w;
    const n = typeof samples==="function" ? samples(offset) : samples[offset];
    return n ? n/10-8 : null;
  }
  function floorAt({x,y,z}) {
    const p=pixel(x,z);
    // Loot may sit on shelves. Choose the highest support below its feet,
    // allowing a small tolerance for source coordinates embedded in a slab.
    let candidate, best=-Infinity,nearest='first',distance=Infinity;
    for (let i=0;i<floors.length;i++) {
      const level=elevation(i,p);
      if(level===null)continue;
      if(Math.abs(y-level)<distance){nearest=floors[i].id;distance=Math.abs(y-level);}
      if(level<=y+.7 && level>best){candidate=floors[i].id;best=level;}
    }
    return candidate || nearest;
  }
  return {pixel,elevation,floorAt};
}
