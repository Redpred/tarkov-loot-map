// Both the orthophoto and the live Factory section sample the same support field.
export const factoryFloorGLSL = `
uniform sampler2D floorAtlas, firstCeiling;
uniform vec2 floorOrigin, floorExtent;
uniform float floorIndex;
bool outsideFactoryFloor(vec3 world){
  if(floorIndex<0.)return false;
  vec2 uv=(vec2(world.x,-world.z)-floorOrigin)/floorExtent;
  vec2 tile=vec2(mod(floorIndex,2.),floorIndex<2.?1.:0.);
  float code=texture2D(floorAtlas,(uv+tile)*.5).r*255.;
  bool ground=floorIndex==1.;
  if(code<.5&&!ground)return true;
  float support=code<.5?0.:code*.1-8.;
  float lower=support-(ground?1.45:.65);
  float upper=support+(floorIndex==0.?1.45:ground?2.45:2.18);
  if(ground){
    float roof=texture2D(firstCeiling,uv).r*255.;
    if(roof>254.)upper=100.;
    else if(roof>0. && roof*.1-8.>support+1.)upper=min(upper,roof*.1-8.-.32);
  }
  return world.y<lower||world.y>upper;
}`;
