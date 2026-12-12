import {bakeUnit} from './atlas-volume-bake.js';
self.onmessage=({data:{detail,buffer,rules}})=>{
  try{const out=bakeUnit(detail,buffer,rules);self.postMessage(out,[out.buffer]);}
  catch(error){self.postMessage({error:error.message});}
};
