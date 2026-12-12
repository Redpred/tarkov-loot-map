import * as THREE from 'three';
import {indexCuts,instanceCut,matchesCut,modelCutHistory,validCut} from './atlas-model-cuts.js';
import {createVolumeHandles} from './atlas-volume-handles.js';
import {exportModelVersion} from './atlas-model-versions.js';

export function instanceMatrix(group,i,target){
  const m=group.matrices,o=i*12;
  return target.set(m[o],m[o+1],m[o+2],m[o+3],m[o+4],m[o+5],m[o+6],m[o+7],m[o+8],m[o+9],m[o+10],m[o+11],0,0,0,1);
}

export function createModelEditor({button,map,quality,world,viewport,camera,initialBox,groups,onEnter,onChange,onSave,invalidate}){
  const panel=document.createElement('section');
  panel.id='modelEditor';panel.hidden=true;panel.setAttribute('aria-label','模型编辑');
  panel.innerHTML=`<div class="model-heading"><strong>模型编辑</strong><button data-close aria-label="关闭模型编辑">关闭</button></div>
    <label class="model-version">使用模型<select data-version aria-label="使用模型"></select></label>
    <div data-edit-tools><div class="model-modes"><button data-mode="single">点选模型</button><button data-mode="box">空间裁剪</button></div>
    <div class="model-isolation"><button data-isolate>隔离选中模型</button><small data-target></small></div>
    <label class="model-opacity">高亮强度<input data-opacity type="range" min="2" max="35" value="10"><output>10%</output></label>
    <p data-help></p><div data-fields hidden><div class="model-axis"><span>坐标（米）</span><span>最小</span><span>最大</span></div>
    ${['X','Y（高）','Z'].map((axis,i)=>`<div class="model-axis"><span>${axis}</span>${[i,i+3].map((k,j)=>`<input type="number" step="any" data-axis="${k}" aria-label="${axis}${j?'最大':'最小'}值">`).join('')}</div>`).join('')}
    <button data-redraw>两点重画</button></div>
    <p data-selection role="status"></p><div class="model-actions"><button data-remove>剔除选中</button><button data-undo>撤销剔除</button></div>
    <div class="model-history"><small data-history></small><button data-export>复制记录</button></div>
    <textarea data-record hidden readonly aria-label="手动复制剔除记录"></textarea></div>
    <button data-bake>保存新模型</button><button data-folder hidden>模型文件夹</button>
    <p data-save-status role="status"></p>`;
  document.querySelector('.map-panel').append(panel);
  button.setAttribute('aria-controls',panel.id);
  const el=s=>panel.querySelector(s),fields=el('[data-fields]'),inputs=[...panel.querySelectorAll('[data-axis]')];
  const overlay=new THREE.Group();overlay.name='Model edit preview';world.add(overlay);
  const color=0xffca4c;
  const tint=new THREE.MeshBasicMaterial({color,transparent:true,opacity:.10,depthTest:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1,side:THREE.DoubleSide});
  tint.forceSinglePass=true;
  const volume=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial({color,transparent:true,opacity:.045,depthTest:false,depthWrite:false}));
  volume.visible=false;volume.renderOrder=1000;world.add(volume);
  const bounds=new THREE.Box3(),frame=new THREE.Box3Helper(bounds,color);
  frame.material.depthTest=false;frame.material.depthWrite=false;frame.renderOrder=1002;frame.visible=false;world.add(frame);
  const matrix=new THREE.Matrix4(),v=new THREE.Vector3();
  let history,sourceVersion,rules=[],applyCuts=indexCuts([]),mode='single',selection=null,anchor=null,timer,storageError='';
  let prefix,view='draft',versions=[],busy=false,drawing=false,ready=false;
  let isolated=null,isolatedBox=null;
  const active=()=>!panel.hidden;
  const draft=()=>view==='draft';
  const selectedVersion=()=>versions.find(v=>v.id===view);
  const drawHandles=createVolumeHandles({viewport,camera,getBox:()=>active()&&draft()&&selection?.box,setBox});
  const mb=n=>(n/1048576).toFixed(2)+' MiB';
  function describe(v){return '原几何 '+mb(v.before)+' → 新几何 '+mb(v.after)+'，压缩几何文件 '+mb(v.packedBytes);}
  function versionMenu(){
    const select=el('[data-version]');
    select.replaceChildren(new Option('编辑草稿','draft'),new Option('原始模型','original'),
      ...versions.map(v=>new Option(new Date(v.created).toLocaleString()+' 保存版',v.id)));
    select.value=view;
  }
  function switchVersion(next){
    isolated=null;isolatedBox=null;
    view=next;localStorage.setItem(prefix+'active',view);resetSelection();
    versionMenu();el('[data-save-status]').textContent=selectedVersion()?describe(selectedVersion()):'';
    syncHistory(true);
  }
  el('[data-version]').onchange=e=>switchVersion(e.target.value);
  el('[data-bake]').onclick=async()=>{
    if(busy||!rules.length||!ready)return;
    busy=true;refresh();
    const status=el('[data-save-status]');
    try{
      const v=await onSave(rules.slice(),sourceVersion,msg=>status.textContent=msg);
      localStorage.setItem(prefix+v.id,JSON.stringify(v));versions.unshift(v);switchVersion(v.id);
    }catch(error){status.textContent='保存失败 · '+error.message;}
    finally{busy=false;refresh();}
  };
  el('[data-folder]').onclick=async()=>{
    try{await exportModelVersion(selectedVersion());}
    catch(error){if(error.name!=='AbortError')el('[data-save-status]').textContent=error.message;}
  };
  const opacity=el('[data-opacity]');
  try{opacity.value=localStorage.getItem('atlas-model-highlight')||10;}catch{}
  function applyOpacity(){
    tint.opacity=Number(opacity.value)/100;volume.material.opacity=tint.opacity*.45;
    el('output').textContent=opacity.value+'%';invalidate();
  }
  opacity.oninput=()=>{applyOpacity();try{localStorage.setItem('atlas-model-highlight',opacity.value);}catch{}};
  tint.opacity=Number(opacity.value)/100;volume.material.opacity=tint.opacity*.45;el('output').textContent=opacity.value+'%';

  function updateMasks(){
    applyCuts=indexCuts(draft()&&!rules.some(r=>r.clip)?rules:[],isolated);
    groups().forEach(applyCuts);
  }
  function syncHistory(force=false){
    const wasClipped=rules.some(r=>r.clip);
    try{rules=history.entries().map(e=>e.rule);storageError='';}
    catch{storageError='无法读取本机编辑记录。';}
    const clipped=rules.some(r=>r.clip);
    updateMasks();
    onChange(force||draft()&&(wasClipped||clipped));refresh();
  }
  function save(undo){
    if(busy||!draft()||!history||(!undo&&el('[data-remove]').disabled))return;
    try{if(undo)history.undo();else history.add(selection);}
    catch{storageError='本机保存失败，请检查可用空间和存储权限。';refresh();return;}
    resetSelection();syncHistory();
  }
  function clearPreview(){
    for(const mesh of [...overlay.children]){mesh.removeFromParent();mesh.dispose();}
    volume.visible=false;frame.visible=false;bounds.makeEmpty();
  }
  function resetSelection(){
    selection=null;anchor=null;drawing=false;
    el('[data-record]').hidden=true;
    for(const field of inputs)field.value='';
  }
  function refresh(){
    clearTimeout(timer);timer=null;clearPreview();
    drawHandles();
    if(!active()){invalidate();return;}
    el('[data-edit-tools]').hidden=!draft();
    el('[data-edit-tools]').inert=busy;
    el('[data-bake]').hidden=!draft();el('[data-bake]').disabled=busy||!rules.length||!ready;
    el('[data-version]').disabled=busy;
    el('[data-folder]').hidden=!selectedVersion()||(!window.tarkovDesktop&&!window.showDirectoryPicker);
    el('[data-folder]').textContent=window.tarkovDesktop?'打开模型文件夹':'导出模型文件夹';
    fields.hidden=mode!=='box';
    const area=mode==='box',box=selection?.box;
    for(const b of panel.querySelectorAll('[data-mode]'))b.setAttribute('aria-pressed',String(mode===b.dataset.mode));
    el('[data-help]').textContent=area?'拖动彩色面柄调整长宽高，拖动中心移动。剪除框内表面，跨界模型保留框外部分。':'点击模型查看外形和尺寸。右键拖动旋转，滚轮缩放。';
    el('[data-remove]').textContent=area?(isolated?'仅剪除该模型框内部分':'剪除框内空间'):'剔除选中';
    let count=0;
    if(selection){
      if(box){
        bounds.min.fromArray(box);bounds.max.fromArray(box,3);
        bounds.getCenter(volume.position);bounds.getSize(volume.scale);volume.visible=true;
      }else for(const group of groups()){
        if(!area&&group.mesh.name!==selection.name)continue;
        const indices=[];
        for(let i=0;i<group.instances;i++){
          if(group.culled?.[i]||!matchesCut(selection,group,i))continue;
          indices.push(i);
          if(!box){
            bounds.expandByPoint(v.fromArray(group.boxes,i*6));
            bounds.expandByPoint(v.fromArray(group.boxes,i*6+3));
          }
        }
        if(!indices.length)continue;
        count+=indices.length;
        const mesh=new THREE.InstancedMesh(group.mesh.geometry,tint,indices.length);
        indices.forEach((i,j)=>mesh.setMatrixAt(j,instanceMatrix(group,i,matrix)));
        mesh.renderOrder=1001;overlay.add(mesh);
      }
    }else if(anchor){
      bounds.setFromCenterAndSize(anchor,v.set(.25,.25,.25));
    }
    frame.visible=!bounds.isEmpty();
    const isolate=el('[data-isolate]');
    isolate.hidden=area&&!isolated;
    isolate.disabled=busy||(!isolated&&!count);
    isolate.textContent=isolated?'显示全部模型':'隔离选中模型';
    el('[data-target]').textContent=isolated?'当前目标：'+isolated.name:'';
    el('[data-remove]').disabled=busy||(!box&&!count)||!history;
    el('[data-undo]').disabled=!rules.length||!history;
    el('[data-export]').disabled=!rules.length;
    let summary='';
    if(selection&&frame.visible){
      const size=bounds.getSize(v).toArray().map(n=>n.toFixed(2)).join(' × ');
      summary=(area?'选框':selection.name.replace(/__\d+_\d+_\d+\.obj$/i,'').replace(/_LOD\d+$/i,''))+
        '\n'+size+' 米（X × 高 × Z）';
    }else if(area){
      summary=anchor?'已标记第一角，请点击对角。':inputs.some(f=>f.value!=='')?'请填写六个坐标，每轴最大值须大于最小值。':'请选择区域的第一角。';
    }else summary=selection?'模型所在分区已卸载。':'等待点选模型';
    el('[data-selection]').textContent=summary;
    el('[data-history]').textContent=storageError||('草稿共 '+rules.length+' 次编辑');
    invalidate();
  }
  function close(){
    if(!active())return;
    panel.hidden=true;button.classList.remove('active');document.body.classList.remove('editing-models');
    if(isolated){isolated=null;isolatedBox=null;updateMasks();onChange(false);}
    resetSelection();refresh();
  }
  function setMode(next){
    mode=next;resetSelection();
    if(mode==='box')setBox(isolatedBox||initialBox());else refresh();
  }
  el('[data-isolate]').onclick=()=>{
    if(isolated){
      const target=isolated;
      isolated=null;isolatedBox=null;resetSelection();mode='single';selection=target;
      updateMasks();onChange(false);refresh();return;
    }
    if(!selection?.name||bounds.isEmpty())return;
    isolated=selection;
    const half=bounds.getSize(new THREE.Vector3()).multiplyScalar(.25).max(new THREE.Vector3(.125,.125,.125));
    const center=bounds.getCenter(new THREE.Vector3());
    isolatedBox=[...center.clone().sub(half).toArray(),...center.add(half).toArray()];
    updateMasks();onChange(false);setMode('box');
  };
  button.onclick=()=>{
    if(active()){close();return;}
    onEnter();panel.hidden=false;button.classList.add('active');document.body.classList.add('editing-models');setMode('single');
  };
  el('[data-close]').onclick=close;
  for(const b of panel.querySelectorAll('[data-mode]'))b.onclick=()=>setMode(b.dataset.mode);
  el('[data-redraw]').onclick=()=>{resetSelection();drawing=true;refresh();};
  el('[data-remove]').onclick=()=>save(false);el('[data-undo]').onclick=()=>save(true);
  el('[data-export]').onclick=async()=>{
    const data={schemaVersion:1,map,sourceVersion,coordinateSystem:'unity-world-xyz',cuts:rules};
    const text=JSON.stringify(data,null,2);
    try{await navigator.clipboard.writeText(text);el('[data-history]').textContent='已复制剔除记录';}
    catch{
      const field=el('[data-record]');field.hidden=false;field.value=text;field.focus();field.select();
      el('[data-history]').textContent='请选择并复制下方记录';
    }
  };
  function readBox(){
    const box=[];
    for(const input of inputs)box[Number(input.dataset.axis)]=input.valueAsNumber;
    const rule=isolated?{box,clip:true,target:isolated}:{box,clip:true};
    selection=validCut(rule)?rule:null;anchor=null;drawing=false;refresh();
  }
  function setBox(box){
    for(const f of inputs)f.value=Number(box[Number(f.dataset.axis)].toFixed(3));
    readBox();
  }
  fields.addEventListener('input',readBox);
  window.addEventListener('keydown',e=>{
    if(!active()||e.defaultPrevented||e.repeat||e.isComposing||document.querySelector('dialog[open]'))return;
    if(e.key==='Escape'){close();button.focus();return;}
    if(e.target.closest?.('input,textarea,select,[contenteditable=true]'))return;
    if(e.key==='Delete'){e.preventDefault();save(false);}
    if((e.ctrlKey||e.metaKey)&&e.code==='KeyZ'&&!e.shiftKey){e.preventDefault();save(true);}
  });
  window.addEventListener('storage',e=>{
    if(history&&(e.key===null||e.key.startsWith(history.prefix)))syncHistory();
  });
  return {
    get active(){return active();},get version(){return selectedVersion();},
    get draftCuts(){return draft()&&rules.some(r=>r.clip)?rules.slice():[];},
    setReady(value){ready=value;el('[data-bake]').disabled=busy||!ready||!rules.length;},drawHandles,close,
    bindVersion(version){
      sourceVersion=version;
      try{
        prefix=['atlas-model-version',map,version,quality.geometry,quality.scenery,''].join('/');
        versions=Object.keys(localStorage).filter(k=>k.startsWith(prefix)&&k!==prefix+'active').flatMap(k=>{
          try{const v=JSON.parse(localStorage.getItem(k));return v?.id&&v.sourceVersion===version?[v]:[];}catch{return [];}
        }).sort((a,b)=>b.created-a.created);
        view=localStorage.getItem(prefix+'active')||'draft';
        if(view!=='original'&&!selectedVersion())view='draft';
        versionMenu();if(selectedVersion())el('[data-save-status]').textContent=describe(selectedVersion());
        history=modelCutHistory(localStorage,map,version);syncHistory();
      }
      catch{history=null;storageError='本机存储不可用。';refresh();}
      button.disabled=false;
    },
    apply(group){applyCuts(group);},
    sceneChanged(){if(active()&&selection?.name&&!timer)timer=setTimeout(refresh,80);},
    pick(hit){
      if(busy||!draft())return;
      if(mode==='single'){
        const group=hit&&groups().find(g=>g.mesh===hit.object);
        selection=group?instanceCut(group,group.drawSources?.[hit.instanceId]??hit.instanceId):null;
      }else if(hit&&(drawing||!selection)){
        const p=hit.point.clone();p.z=-p.z;
        if(!anchor){resetSelection();drawing=true;anchor=p;}
        else{
          const box=new THREE.Box3().setFromPoints([anchor,p]);
          const min=box.min.toArray(),max=box.max.toArray();
          for(let i=0;i<3;i++)if(max[i]-min[i]<.2){min[i]-=.1;max[i]+=.1;}
          for(const input of inputs){
            const k=Number(input.dataset.axis);
            input.value=k<3?Math.floor(min[k]*100)/100:Math.ceil(max[k-3]*100)/100;
          }
          readBox();return;
        }
      }
      refresh();
    }
  };
}
