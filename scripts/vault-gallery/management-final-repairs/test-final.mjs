import { editFrontmatterText } from '../../../src/shared/frontmatter-editor.ts'
import { readIpcRegistration } from '../../lib/read-ipc-registration.mjs'
import { readMainSource } from '../../lib/read-source.mjs'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import vm from 'node:vm'
import {transformSync,build} from 'esbuild'
import { randomBytes } from 'node:crypto'
import { pathStaysInside } from '../../../src/main/path-containment.ts'
import { newTalkSource } from '../../../src/shared/redesign-window-source.ts'
const source=readMainSource()
const root=fs.mkdtempSync(path.resolve('scripts/vault-gallery/management-final-repairs/.fs-'))
try{
 const handlers=new Map();let held=false;let refuseStrip=true;let failureMode="strip-refuse";let duringTrash=()=>{}
 const outline=path.join(root,'old/old-outline.md');fs.mkdirSync(path.dirname(outline));fs.writeFileSync(outline,'---\ntitle: Old\nhandout_url: https://fixture.invalid/old\n---\nDirty text\n')
 const context={openTalks:{set(){}},slidePreviewRequests:new Map(),cancelThumbnailRender(){},cancelEditorThumbnails(){},latestThumbnailRequest:{cancel(){}},...fs,...path,console,ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},writableRootFor:()=>root,vaultRootFor:()=>root,otherEditorUnder:()=>held,otherEditorHolding:()=>held?{}:null,editorWindows:new Map(),pathSep:path.sep,resolvePath:path.resolve,canonicalOutlinePath:p=>p,outlineDiskGuard:{forget(){}},outlineRecovery:{rekey:async()=>{}},invalidateVaultCaches(){},mkdirInVault:(_,p)=>fs.mkdirSync(p,{recursive:true}),shell:{trashItem:async p=>{await duringTrash(p);fs.renameSync(p,path.join(root,'fixture-bin'))}},talkFolderOfOutline:(_,p)=>({ok:true,path:path.dirname(p)}),siblingTalkFolder:(_,p,slug)=>({ok:true,path:path.join(path.dirname(p),slug)}),folderSlugFor:s=>s,talkPlace:p=>{const a=fs.lstatSync(path.dirname(p)),b=fs.lstatSync(p);return `${a.dev}:${a.ino}/${b.dev}:${b.ino}`},slugifyTalk:s=>s.toLowerCase().replaceAll(' ','-'),renameSlugFiles:(dir,old,slug)=>fs.renameSync(path.join(dir,old+'-outline.md'),path.join(dir,slug+'-outline.md')),findOutlineIn:dir=>path.join(dir,fs.readdirSync(dir).find(n=>n.endsWith('-outline.md'))),retitleOutline:async(p,t)=>fs.writeFileSync(p,fs.readFileSync(p,'utf8').replace('title: Old','title: '+t)),writeTalkOutline:async(p,transform,origin)=>{if(refuseStrip && origin===(failureMode.startsWith('retitle')?'retitle':'strip-published')){if(failureMode.endsWith('throw'))throw Error('injected writer exception');return {ok:false,error:'injected writer refusal'}};fs.writeFileSync(p,transform(fs.readFileSync(p,'utf8')));return {ok:true}},talkInfoFor:dir=>({path:dir,outlinePath:path.join(dir,fs.readdirSync(dir).find(n=>n.endsWith('-outline.md')))}) ,moveTalkTargets:(_,p,topic)=>({ok:true,srcDir:path.dirname(p),destParent:path.join(root,topic),dest:path.join(root,topic,path.basename(path.dirname(p)))})}
 context.galleryEpoch=0;context.outlineIdentity=p=>({key:fs.existsSync(p)?`${fs.statSync(p).dev}:${fs.statSync(p).ino}`:p});context.writableRootFor=()=>root;context.galleryReservations=new Map();context.openRequests={claimed(){}};context.noteAppOpen=()=>{};context.bringToFront=()=>{};context.outlineDiskGuard.release=()=>{};context.outlineDiskGuard.openUnder=()=>[];context.outlineDiskGuard.check=async()=>{};
 Object.assign(context, { abortSlidePreviews() {}, pathStaysInside, newTalkSource, randomBytes })
 context.editorJournalSources = new Map()
 vm.createContext(context)
 vm.runInContext(transformSync(source.slice(source.indexOf("const movedEditorReceipts ="),source.indexOf("const galleryReservations =")),{loader:"ts"}).code,context)
 const claimStart=source.indexOf("function claimTalkForWindow(");vm.runInContext(transformSync(source.slice(claimStart,source.indexOf("\nipcMain.handle('window:claim-talk'",claimStart)),{loader:"ts"}).code,context)
 const transferStart=source.indexOf("function transferMovedEditor(");vm.runInContext(transformSync(source.slice(transferStart,source.indexOf("// Vault-relative path",transferStart)),{loader:"ts"}).code,context);context.establishedGalleryClaims=new Map();context.galleryClaimEpochs=new Map();
 context.editFrontmatterText = editFrontmatterText;
 const retitleStart=source.indexOf('async function retitleOutline(');vm.runInContext(transformSync(source.slice(retitleStart,source.indexOf('// A clone is NOT published',retitleStart)),{loader:'ts'}).code,context);
 const strip=source.slice(source.indexOf('async function stripPublishedFields('),source.indexOf('\nfunction findOutlineIn('));vm.runInContext(transformSync(strip,{loader:'ts'}).code,context)
 for(const name of ['clone-talk','rename-talk','move-talk','delete-talk','rename-folder','delete-folder']) vm.runInContext(transformSync(readIpcRegistration('vault:'+name),{loader:'ts'}).code,context)
 context.writableRootOfVault=()=>root;context.vaultRel=p=>path.relative(root,p);context.renameFolderTargets=(_,rel,name)=>({ok:true,src:path.join(root,rel),dest:path.join(root,name)});context.deleteFolderTarget=(_,rel)=>({ok:true,path:path.join(root,rel)});
 const recoverStart=source.indexOf("ipcMain.handle('window:recover-moved-talk'");vm.runInContext(transformSync(source.slice(recoverStart,source.indexOf('\n})',recoverStart)+3),{loader:'ts'}).code,context);
 const adoptStart=source.indexOf("ipcMain.handle('window:adopt-moved-talk'");vm.runInContext(transformSync(source.slice(adoptStart,source.indexOf("\n})",adoptStart)+3),{loader:'ts'}).code,context);
 const event={sender:{id:1}};context.editorWindows.set(1,{win:{isDestroyed:()=>false},outlinePath:null});context.editorWindows.set(2,{win:{isDestroyed:()=>false},outlinePath:null});duringTrash=async p=>assert.equal(context.claimTalkForWindow(2,path.join(p,"old-outline.md")).ok,false,'claim must refuse during awaited Bin');
 held=true;assert.equal((await handlers.get('vault:rename-talk')(event,outline,'Renamed')).error,'open-elsewhere');assert.equal(await handlers.get('vault:clone-talk')(event,outline,'Copy'),null);assert.equal(await handlers.get('vault:move-talk')(event,outline,'nested'),null);assert.equal(await handlers.get('vault:delete-talk')(event,outline),false);assert.equal(fs.existsSync(outline),true)
 held=false;for(failureMode of ['retitle-refuse','retitle-throw','strip-refuse','strip-throw']){assert.equal(await handlers.get('vault:clone-talk')(event,outline,'Copy'),null);assert.equal(fs.existsSync(path.join(root,'copy')),false,failureMode+' must not publish a discoverable duplicate');assert.match(fs.readFileSync(outline,'utf8'),/handout_url/)}refuseStrip=false;
 held=false;fs.mkdirSync(path.join(root,'taken'));assert.equal((await handlers.get('vault:rename-talk')(event,outline,'Taken')).error,'target-exists');assert.equal(fs.existsSync(outline),true);const copy=await handlers.get('vault:clone-talk')(event,outline,'Copy');assert.ok(copy);assert.notEqual(copy.outlinePath,outline);assert.doesNotMatch(fs.readFileSync(copy.outlinePath,'utf8'),/handout_url/);assert.match(fs.readFileSync(outline,'utf8'),/handout_url/)
 const writerBeforeRace=context.writeTalkOutline;context.writeTalkOutline=async(...args)=>{const result=await writerBeforeRace(...args);if(args[2]==='strip-published'){fs.mkdirSync(path.join(root,'race'));fs.writeFileSync(path.join(root,'race/unrelated'),'concurrent output')}return result};assert.equal(await handlers.get('vault:clone-talk')(event,outline,'Race'),null);assert.equal(fs.readFileSync(path.join(root,'race/unrelated'),'utf8'),'concurrent output');assert.equal(fs.readdirSync(root).some(name=>name.startsWith('.tw-clone-')),false);context.writeTalkOutline=writerBeforeRace;
 fs.mkdirSync(path.join(root,'nested/old'),{recursive:true});assert.equal(await handlers.get('vault:move-talk')(event,outline,'nested'),null);assert.equal(fs.existsSync(outline),true);fs.rmSync(path.join(root,'nested/old'),{recursive:true})
 const renamed=await handlers.get('vault:rename-talk')(event,copy.outlinePath,'Renamed');assert.ok(renamed);assert.equal(fs.existsSync(copy.outlinePath),false);assert.match(fs.readFileSync(renamed.outlinePath,'utf8'),/Dirty text/);
 const moved=await handlers.get('vault:move-talk')(event,outline,'nested');assert.equal(fs.existsSync(outline),false);assert.match(fs.readFileSync(moved.outlinePath,'utf8'),/Dirty text/)
 assert.equal(await handlers.get('vault:delete-talk')(event,moved.outlinePath),true);assert.equal(fs.existsSync(moved.outlinePath),false);assert.match(fs.readFileSync(path.join(root,'fixture-bin/old-outline.md'),'utf8'),/Dirty text/)

 const load=async file=>{const built=await build({entryPoints:[file],bundle:true,write:false,platform:'node',format:'esm'});return import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].text).toString('base64'))};
 const {useTalkActions}=await load('src/renderer/src/components/talklist/actions.ts');const {adoptMovedTalk}=await load('src/renderer/src/lib/talkSelection.ts');
 globalThis.CustomEvent=class{constructor(type,o){this.type=type;this.detail=o?.detail}};
 globalThis.window={dispatchEvent(){},tw:{windows:{recoverMovedTalk:async from=>handlers.get('window:recover-moved-talk')(event,from)},vault:Object.fromEntries(['renameTalk','moveTalk','renameFolder'].map(name=>[name,async(...args)=>handlers.get('vault:'+name.replace(/[A-Z]/g,m=>'-'+m.toLowerCase()))(event,...args)]))}};
 let active={...renamed,vaultId:'v',title:'Renamed'},leaves=0,prompt,reported;
 context.editorWindows.get(1).outlinePath=active.outlinePath;
 const deps=()=>({talks:[active],vaults:[{id:'v',root,open:true}],activeTalk:active,leaveActive:async()=>++leaves===1,onRefresh:async()=>{throw Error('injected refresh failure')},onSelectTalk:(talk,from)=>{assert.equal(context.claimTalkForWindow(1,null).ok,false,'pending adoption holds outgoing owner');return adoptMovedTalk(talk,from,{current:()=>active,confirm:(f,t)=>handlers.get('window:adopt-moved-talk')(event,f,t),adopt:t=>active=t})},onOperationResult:r=>reported=r,setPrompt:p=>prompt=p,setConfirm(){},setMenu(){},setMoveMenu(){},setFocusKey(){}});
 const actualUnder=context.otherEditorUnder;context.otherEditorUnder=p=>p.endsWith('competitor');const before=active.outlinePath;assert.equal((await handlers.get('vault:rename-talk')(event,before,'Competitor')).error,'open-elsewhere');assert.ok(fs.existsSync(before));assert.equal(context.editorWindows.get(1).outlinePath,before);context.otherEditorUnder=actualUnder;
 let actions=useTalkActions(deps());actions.startRename(active);await prompt.onSubmit('Transferred');assert.equal(leaves,1);assert.ok(fs.existsSync(active.outlinePath));assert.equal(context.editorWindows.get(1).outlinePath,active.outlinePath);assert.equal(reported.talk.outlinePath,active.outlinePath);
 const {galleryRows}=await load('src/shared/vault-gallery.ts');const membership=()=>{const talks=[];const walk=dir=>{for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())walk(file);else if(entry.name.endsWith('-outline.md'))talks.push({vaultId:'v',relativeOutline:path.relative(root,file),title:entry.name,slug:entry.name})}};walk(root);return {id:'v',name:'Fixture',status:'stale',talks}};const count=folder=>galleryRows(membership(),'', '').folders.find(f=>f.path===folder)?.count??0;
 leaves=0;actions=useTalkActions(deps());await actions.doMove(active,'source');assert.equal(count('source'),1);assert.equal(count('nested'),0);
 leaves=0;actions=useTalkActions(deps());await actions.doMove(active,'nested');assert.equal(count('source'),0);assert.equal(count('nested'),1);assert.equal(leaves,1);assert.ok(fs.existsSync(active.outlinePath));assert.equal(context.editorWindows.get(1).outlinePath,active.outlinePath);
 leaves=0;actions=useTalkActions(deps());actions.onFolderAction('nested','rename','v');await prompt.onSubmit('renested');assert.equal(leaves,1);assert.ok(fs.existsSync(active.outlinePath));assert.equal(context.editorWindows.get(1).outlinePath,active.outlinePath);
 context.parseOpenInNewWindowTarget=x=>x;context.refuseOpenTarget=()=>null;context.outlineRefused=()=>null;context.vaultRegistry={get:()=>({})};context.rootOfVault=()=>root;context.createWindow=()=>{throw Error('must not create a window during mutation')};
 const windowStart=source.indexOf("ipcMain.handle('window:open-in-new-window'");vm.runInContext(transformSync(source.slice(windowStart,source.indexOf("\n})",windowStart)+3),{loader:'ts'}).code,context);
 const heldStart=source.indexOf('function otherEditorHolding(');context.galleryReservations=new Map();context.liveWindow=()=>true;context.outlineIdentity=p=>({key:p});context.editorEntryForOutline=(entries,p,live,except)=>[...entries].find(e=>e.win!==except&&e.outlinePath===p);vm.runInContext(transformSync(source.slice(heldStart,source.indexOf('/** Restore, show',heldStart)),{loader:'ts'}).code,context);
 context.galleryReservations.set(2,active.outlinePath);assert.equal(await handlers.get('vault:delete-folder')(event,'renested','v'),false);assert.ok(fs.existsSync(active.outlinePath));context.galleryReservations.clear();
 // Bin failure preserves baseline and releases its exclusion for subsequent claims.
 let checkedFailure=0;context.outlineDiskGuard.openUnder=()=>[active.outlinePath];context.outlineDiskGuard.check=async()=>{checkedFailure++};let reachedTrash=false;context.shell.trashItem=async()=>{reachedTrash=true;assert.equal(context.claimTalkForWindow(2,active.outlinePath).ok,false);assert.equal(handlers.get('window:open-in-new-window')(event,{kind:'talk',outlinePath:active.outlinePath}).ok,false);assert.equal(handlers.get('window:open-in-new-window')(event,{kind:'folder',topic:'renested',vaultId:'v'}).ok,false);throw Error('injected Trash failure')};assert.equal(await handlers.get('vault:delete-folder')(event,'renested','v'),false);assert.equal(reachedTrash,true,'exercise failure inside actual awaited Trash');assert.equal(checkedFailure,1,'failed Trash checks retained removed-file tracking');assert.ok(fs.existsSync(active.outlinePath));assert.equal(context.claimTalkForWindow(1,active.outlinePath).ok,true);

 // Actual create handler interleavings, with the writer held across an await.
 context.editorWindows.get(1).outlinePath=null;context.editorWindows.get(2).outlinePath=null;
 context.outlineDiskGuard.openUnder=()=>[];
 context.outlineIdentity=p=>({key:fs.existsSync(p)?`${fs.statSync(p).dev}:${fs.statSync(p).ino}`:p});
 context.vaultOfRoot=()=>null;context.metadataDefaults=()=>({});context.talkFolderRelOf=()=>'';
 context.resolveNewTalkDefaults=()=>({defaults:{}});context.applyMetadataDefaults=()=>({edits:[]});context.parseFrontmatterPairs=()=>[];context.normaliseMetadataDefaults=()=>({});context.METADATA_REGISTRY={};context.invalidateTalkCache=()=>{};
 context.newTalkFolder=(_,slug,rel)=>({ok:true,path:path.join(root,rel||'',slug)});
 context.createFolderTarget=(_,name,parent)=>({ok:true,path:path.join(root,parent||'',name)});
 for(const name of ['create-talk','create-folder']) vm.runInContext(transformSync(readIpcRegistration('vault:'+name),{loader:'ts'}).code,context)
 let releaseWriter, writerStarted;const startedWriter=new Promise(r=>writerStarted=r),pendingWriter=new Promise(r=>releaseWriter=r);
 context.writeTalkOutline=async(p,text)=>{writerStarted();await pendingWriter;fs.writeFileSync(p,text);return {ok:true}};
 const creating=handlers.get('vault:create-talk')(event,{title:'Fresh',slug:'fresh',topicFolder:'creating'});await startedWriter;
 assert.equal(await handlers.get('vault:delete-folder')({sender:{id:2}},'creating'),false);
 releaseWriter();const fresh=await creating;assert.ok(fs.existsSync(fresh.outlinePath));
 let releaseBin,binStarted;const startedBin=new Promise(r=>binStarted=r),pendingBin=new Promise(r=>releaseBin=r);
 context.shell.trashItem=async p=>{binStarted();await pendingBin;fs.renameSync(p,path.join(root,'bin-creating'))};
 const binning=handlers.get('vault:delete-folder')({sender:{id:2}},'creating');await startedBin;
 assert.equal(await handlers.get('vault:create-talk')(event,{title:'Denied',slug:'denied',topicFolder:'creating'}),null);
 assert.equal(handlers.get('vault:create-folder')(event,'denied','creating'),null);
 assert.equal(fs.existsSync(path.join(root,'creating/denied')),false);releaseBin();assert.equal(await binning,true);
 context.writeTalkOutline=async(p)=>{fs.writeFileSync(path.join(path.dirname(p),'concurrent-output'),'keep');throw Error('writer failure')};assert.equal(await handlers.get('vault:create-talk')(event,{title:'Fail',slug:'fail',topicFolder:'failure'}),null);
 assert.equal(fs.readFileSync(path.join(root,'failure/fail/concurrent-output'),'utf8'),'keep');context.writeTalkOutline=async(p,text)=>{fs.writeFileSync(p,text);return {ok:true}};assert.ok(await handlers.get('vault:create-talk')({sender:{id:2}},{title:'Retry',slug:'retry',topicFolder:'failure'}));
 console.log('PASS S3 create-before-Bin, Bin-before-create, folder exclusion, writer throw release; actual handlers/filesystem');
 // Adjacent creation routes use the same reservation seam.
 context.workFileWriteRoot=()=>root;context.createWorkFile=()=>({ok:true});context.addWorkFileStep=()=>({ok:true});context.setWorkFileStepLocal=()=>({ok:true});
 for(const name of ['create','add-step','set-step-local']) {const start=source.indexOf("ipcMain.handle('work-files:"+name+"'");vm.runInContext(transformSync(source.slice(start,source.indexOf('\n})',start)+3),{loader:'ts'}).code,context)}
 const hold=context.reserveManagementMutation(2,[path.join(root,'Work files')]);assert.ok(hold);for(const name of ['create','add-step','set-step-local'])assert.equal(handlers.get('work-files:'+name)(event,{}).ok,false);hold();assert.equal(handlers.get('work-files:create')(event,{}).ok,true);
 let importer;context.registerImporterIpc=options=>importer=options;context.dialog={};context.platform='darwin';context.process=process;context.app={isPackaged:false};context.writableVaultRoot=()=>root;
 const importerStart=source.indexOf('registerImporterIpc({');vm.runInContext(transformSync(source.slice(importerStart,source.indexOf('\n})',importerStart)+3),{loader:'ts'}).code,context);
 for(const channel of ['importer:start','importer:resume']) {
   let releaseImport,entered;const enteredPromise=new Promise(r=>entered=r),pendingImport=new Promise(r=>releaseImport=r);
   importer.ipcMain.handle(channel,async()=>{entered();await pendingImport;return 'done'});
   const running=handlers.get(channel)(event,{});await enteredPromise;assert.equal(await handlers.get('vault:create-talk')({sender:{id:2}},{title:'Denied',slug:'denied-import'}),null);releaseImport();assert.equal(await running,'done');
   const blocker=context.reserveManagementMutation(2,[path.join(root,'reserved')]);assert.ok(blocker);await assert.rejects(handlers.get(channel)(event,{}),/pending/);blocker();
 }
 console.log('PASS actual Work file handlers and production importer registration guard: overlap refusal, awaited lifetime, release');
 // Mounted-category publication failure: no outline, source and partial concurrent output survive.
 const linkBefore=context.linkSync;context.linkSync=()=>{const error=Error('cross-device');error.code='EXDEV';throw error};
 const cloneSource=path.join(root,'failure/retry/retry-outline.md');assert.equal(await handlers.get('vault:clone-talk')(event,cloneSource,'Mounted'),null);assert.ok(fs.existsSync(cloneSource));assert.equal(fs.existsSync(path.join(root,'failure/mounted/mounted-outline.md')),false);context.linkSync=linkBefore;
 console.log('PASS clone hardlink EXDEV: no discoverable outline; source preserved');
 // Commit survives post-transfer ancillary exceptions; receipt validation and retry.
 for(const operation of ['move-talk','rename-folder']) for(const fault of ['invalidate','notify','rekey']) {
   const category='fault-'+operation+'-'+fault;const dir=path.join(root,category,'item');fs.mkdirSync(dir,{recursive:true});const old=path.join(dir,'item-outline.md');fs.writeFileSync(old,'typing');context.editorWindows.get(1).outlinePath=old;
   context.invalidateVaultCaches=()=>{if(fault==='invalidate')throw Error('post-transfer invalidate fault')};context.outlineDiskGuard.release=()=>{if(fault==='notify')throw Error('post-transfer notify fault')};context.outlineRecovery.rekey=()=>{if(fault==='rekey')throw Error('post-transfer rekey fault');return Promise.resolve()};
   const result=await (operation==='move-talk'?handlers.get('vault:move-talk')(event,old,'destination-'+operation+'-'+fault):handlers.get('vault:rename-folder')(event,category,'destination-'+operation+'-'+fault));assert.ok(result);
   const recover=handlers.get('window:recover-moved-talk'),ack=handlers.get('window:adopt-moved-talk');const actual=recover(event,old).talk;assert.ok(actual);assert.ok(fs.existsSync(actual.outlinePath));assert.equal(recover({sender:{id:2}},old).kind,'no-receipt');assert.equal(ack({sender:{id:2}},old,actual.outlinePath).ok,false);
   context.galleryEpoch++;assert.equal(recover(event,old).kind,'recoverable');const rootFor=context.writableRootFor;context.writableRootFor=()=>root+'-replacement';assert.equal(recover(event,old).kind,'revoked');assert.equal(ack(event,old,actual.outlinePath).ok,false);context.writableRootFor=rootFor;
   const original=actual.outlinePath+'.saved';fs.renameSync(actual.outlinePath,original);fs.writeFileSync(actual.outlinePath,'replacement');assert.equal(recover(event,old).kind,'revoked');assert.equal(ack(event,old,actual.outlinePath).ok,false);fs.unlinkSync(actual.outlinePath);fs.renameSync(original,actual.outlinePath);
   context.outlineDiskGuard.release=()=>{};assert.equal(context.claimTalkForWindow(1,null).ok,false);assert.equal(ack(event,old,actual.outlinePath).ok,true);assert.equal(ack(event,old,actual.outlinePath).ok,true);assert.ok(recover(event,old));assert.equal(context.claimTalkForWindow(1,null).ok,true);
 }
 console.log('PASS S1 actual move/folder handlers: invalidate throw preserves success, query retry, wrong sender/root/path reuse refusal, failed ack retains barrier, idempotent settlement');
 console.log('PASS real main/controller/adoption rename, move and active subtree rename: leave once, refresh rejection, coherent editor/main identity; category Bin failure excludes claims and releases reservation');
 console.log('PASS actual extracted main handlers on owned filesystem fixtures: owner refusal before copy/move/Bin, distinct unpublished duplicate, collision preserves source, move preserves bytes, recoverable Bin fixture')
}finally{fs.rmSync(root,{recursive:true,force:true})}
