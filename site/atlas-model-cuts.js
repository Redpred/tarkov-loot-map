// Instance matrices and bounding boxes use the exporter's Unity world coordinates.
// Draw slots change with the height slider, the original transforms do not.
export function instanceCut(group,index){
  return {name:group.mesh.name,matrix:Array.from(group.matrices.subarray(index*12,index*12+12))};
}

const vector=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(Number.isFinite);
const validInstance=id=>typeof id?.name==='string'&&id.name.length>0&&vector(id.matrix,12);

export function validCut(rule){
  if(rule?.box)return vector(rule.box,6)&&rule.box.slice(0,3).every((v,i)=>v<rule.box[i+3])
    &&(!Object.hasOwn(rule,'target')||rule.clip===true&&validInstance(rule.target));
  return validInstance(rule)&&!Object.hasOwn(rule,'target')&&!rule.clip;
}

export function matchesInstance(id,group,index){
  return id.name===group.mesh.name&&id.matrix.every((v,i)=>v===group.matrices[12*index+i]);
}

export function matchesCut(rule,group,index){
  if(rule.box){
    if(rule.target&&!matchesInstance(rule.target,group,index))return false;
    const offset=6*index,b=group.boxes;
    for(let i=0;i<3;i++)if(b[offset+i]<rule.box[i]||b[offset+i+3]>rule.box[i+3])return false;
    return true;
  }
  return matchesInstance(rule,group,index);
}

export function indexCuts(rules,isolated=null){
  const boxes=[],byName=new Map();
  for(const rule of rules){
    if(!validCut(rule))continue;
    if(rule.box){boxes.push(rule);continue;}
    if(!byName.has(rule.name))byName.set(rule.name,new Set());
    byName.get(rule.name).add(rule.matrix.join(','));
  }
  return group=>{
    group.culled=null;
    const matrices=byName.get(group.mesh.name);
    if(!boxes.length&&!matrices&&!isolated)return;
    for(let i=0;i<group.instances;i++){
      if((isolated&&!matchesInstance(isolated,group,i))||boxes.some(rule=>matchesCut(rule,group,i))||matrices?.has(group.matrices.subarray(12*i,12*i+12).join(','))){
        group.culled??=new Uint8Array(group.instances);
        group.culled[i]=1;
      }
    }
  };
}

// One entry per edit lets independent tabs append without replacing each other's work.
export function modelCutHistory(storage,map,version){
  const prefix='atlas-model-cut-v1/'+map+'/'+version+'/';
  function entries(){
    const result=[];
    for(let i=0;i<storage.length;i++){
      const key=storage.key(i);
      if(!key?.startsWith(prefix))continue;
      let rule;
      try{rule=JSON.parse(storage.getItem(key));}catch{continue;}
      if(validCut(rule))result.push({key,rule});
    }
    return result.sort((a,b)=>a.key.localeCompare(b.key));
  }
  return {prefix,entries,
    add(rule){
      if(!validCut(rule))throw Error('选区无效');
      const last=entries().at(-1)?.key.slice(prefix.length).split('-')[0];
      const order=Math.max(Date.now(),Number(last||0)+1);
      storage.setItem(prefix+order+'-'+crypto.randomUUID(),JSON.stringify(rule));
    },
    undo(){const last=entries().at(-1);if(last)storage.removeItem(last.key);}
  };
}
