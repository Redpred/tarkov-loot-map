import fs from 'node:fs/promises';
import path from 'node:path';

export function modelVersionFiles(root,openFolder){
  const pending=new Set();
  const safeDir=async dir=>{const stat=await fs.lstat(dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('模型目录无效');};
  return async (action,id,name,bytes)=>{
    if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))throw Error('模型版本无效');
    const dir=path.join(root,id),temp=dir+'.building';
    await fs.mkdir(root,{recursive:true});await safeDir(root);
    if(action==='begin'){await fs.mkdir(temp);pending.add(id);return;}
    if(action==='open'){await safeDir(dir);const error=await openFolder(dir);if(error)throw Error(error);return;}
    if(action==='read'||action==='write'){
      if(!/^(?:manifest\.json|(?:model|s_-?\d+_-?\d+)\.(?:json|bin\.gz))$/.test(name))throw Error('模型文件名无效');
    }
    if(action==='read'){
      await safeDir(dir);const file=path.join(dir,name),s=await fs.lstat(file);
      if(!s.isFile()||s.isSymbolicLink())throw Error('模型文件无效');
      return new Uint8Array(await fs.readFile(file));
    }
    if(!pending.has(id))throw Error('保存任务已结束');
    await safeDir(temp);
    if(action==='write'){await fs.writeFile(path.join(temp,name),bytes,{flag:'wx'});return;}
    if(action==='commit'){await fs.rename(temp,dir);pending.delete(id);return;}
    if(action==='abort'){await fs.rm(temp,{recursive:true});pending.delete(id);return;}
    throw Error('模型文件操作无效');
  };
}
