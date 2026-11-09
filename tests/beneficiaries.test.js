import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { app, authorizeEmployee, resolveLoggedInEntity, getBeneficiariesForEntity, databasePool } from '../server.js';

const controllerSource = readFileSync(new URL('../../app/components/groupedClaims/controllers/claimCustomController.js', import.meta.url), 'utf8');
function helpers() {
  const start=controllerSource.indexOf('        function isBeneficiaryField(');
  const end=controllerSource.indexOf('        function getClaimUnitInput(',start);
  return vm.runInNewContext('(function(){' + controllerSource.slice(start,end) + '; return {isBeneficiaryField,getBeneficiaryOptions,loadBeneficiaries};})()', context);
}
const context={vm:{beneficiaryItems:[],config:{claimUnitInputDisplayItems:[]},claim:{}},authService:{authentication:{employeeID:3}},$window:{},$http:{},Array,Error,encodeURIComponent};

test('only beneficiary text fields become pickers',()=>{
  const h=helpers();
  assert.equal(h.isBeneficiaryField({fieldAlias:'Name of Beneficiary 1',fieldType:'T'}),true);
  assert.equal(h.isBeneficiaryField({modelName:'Beneficiary2',property:'N'}),true);
  assert.equal(h.isBeneficiaryField({fieldAlias:'Beneficiary amount',fieldType:'C'}),false);
  assert.equal(h.isBeneficiaryField({fieldAlias:'Invoice number',fieldType:'T'}),false);
  assert.equal(h.isBeneficiaryField({fieldAlias:'Beneficiary',fieldType:'T',status:'I'}),false);
});
test('saved names remain visible without changing the loaded list',()=>{
  context.vm.beneficiaryItems=[{name:'Current',label:'Current'}];
  const options=helpers().getBeneficiaryOptions({value:'Previous'});
  assert.equal(options[0].name,'Previous');
  assert.equal(context.vm.beneficiaryItems.length,1);
  assert.equal(helpers().getBeneficiaryOptions({value:'Current'}).length,1);
});
test('logged-in user lookup ignores claim applicant and preserves name strings',async()=>{
  context.vm.config.claimUnitInputDisplayItems=[{fieldAlias:'Beneficiary',fieldType:'T'}];
  context.vm.claim={applicantEmployeeID:12};
  context.authService.authentication.entityID=1950;
  context.$http.get=async(url,options)=>{
    assert.equal(url,'/api/beneficiaries/current?entityID=1950');
    assert.equal(options.withCredentials,true);
    return {data:[{genEntityID:999,firstName:'Example',lastName:'Person',entityCode:'B1'}]};
  };
  await helpers().loadBeneficiaries();
  assert.equal(context.vm.beneficiaryItems[0].name,'Example Person');
  assert.equal(context.vm.beneficiariesLoading,false);
});
test('lookup failures allow retry and reset loading state',async()=>{
  context.$http.get=async()=>{throw Error('unavailable')};
  await helpers().loadBeneficiaries();
  assert.match(context.vm.beneficiaryError,/retry/);
  assert.equal(context.vm.beneficiariesLoading,false);
});
test('unrelated claims do not request beneficiary data',()=>{
  context.vm.config.claimUnitInputDisplayItems=[{fieldAlias:'Invoice',fieldType:'T'}];
  context.$http.get=()=>{throw Error('unexpected request')};
  helpers().loadBeneficiaries();
});
test('authorization requires identity and Sage claim permission',async()=>{
  assert.equal(await authorizeEmployee({headers:{}},12),401);
  const original=globalThis.fetch;
  try {
    globalThis.fetch=async(url,options)=>{
      assert.equal(url.pathname,'/api/employee/getImpersonationEmployees');
      assert.equal(options.headers.cookie,'session=test');
      return new Response(JSON.stringify([{employeeID:12,createClaimsWorkflowItem:true,canStartWorkflow:true}]),{headers:{'content-type':'application/json'}});
    };
    assert.equal(await authorizeEmployee({headers:{cookie:'session=test'}},12),200);
    assert.equal(await authorizeEmployee({headers:{cookie:'session=test'}},13),403);
    globalThis.fetch=async()=>new Response(JSON.stringify([{employeeID:12,createClaimsWorkflowItem:true,canStartWorkflow:false}]),{headers:{'content-type':'application/json'}});
    assert.equal(await authorizeEmployee({headers:{cookie:'session=test'}},12),403);
    globalThis.fetch=async()=>new Response('',{status:401});
    assert.equal(await authorizeEmployee({headers:{cookie:'session=test'}},12),401);
    globalThis.fetch=async()=>new Response('<html>Login</html>',{headers:{'content-type':'text/html'}});
    assert.equal(await authorizeEmployee({headers:{cookie:'session=test'}},12),502);
  } finally {globalThis.fetch=original;}
});
test('HTTP validates entity IDs, protects current-user lookups, and restricts CORS origins',async()=>{
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  try {
    for(const id of ['0','-1','abc','1.5','2147483648'])
      assert.equal((await fetch(base+'/api/beneficiaries/'+id)).status,400);
    assert.equal((await fetch(base+'/api/beneficiaries/current')).status,401);
    const foreignOrigin=await fetch(base+'/api/beneficiaries/current',{headers:{origin:'https://foreign.example'}});
    assert.equal(foreignOrigin.status,401);
    assert.equal(foreignOrigin.headers.get('access-control-allow-origin'),null);
    const preflight=await fetch(base+'/api/beneficiaries/current',{method:'OPTIONS',headers:{origin:'http://mupuma-7','access-control-request-method':'GET'}});
    assert.equal(preflight.status,204);
    assert.equal(preflight.headers.get('access-control-allow-origin'),'http://mupuma-7');
    assert.equal(preflight.headers.get('access-control-allow-credentials'),'true');
    const deniedPreflight=await fetch(base+'/api/beneficiaries/current',{method:'OPTIONS',headers:{origin:'https://foreign.example','access-control-request-method':'GET'}});
    assert.equal(deniedPreflight.status,403);
  } finally {await new Promise(resolve=>server.close(resolve));}
});


test('current user identity comes from Sage, never supplied employee or entity IDs',async()=>{
  assert.deepEqual(await resolveLoggedInEntity({headers:{}}),{status:401});
  const original=globalThis.fetch;
  try {
    globalThis.fetch=async(url,options)=>{
      assert.equal(url.pathname,'/api/userInfo/getUserInfoByUserName/');
      assert.equal(options.headers.cookie,'session=test');
      return new Response(JSON.stringify({entityID:1950,employeeID:12}),{headers:{'content-type':'application/json'}});
    };
    assert.deepEqual(await resolveLoggedInEntity({headers:{cookie:'session=test'},params:{entityID:999}}),{status:200,entityID:1950,employeeID:12});
    globalThis.fetch=async()=>new Response(JSON.stringify({employeeID:12}),{headers:{'content-type':'application/json'}});
    assert.deepEqual(await resolveLoggedInEntity({headers:{cookie:'session=test'}}),{status:502});
    globalThis.fetch=async()=>new Response('',{status:401});
    assert.deepEqual(await resolveLoggedInEntity({headers:{cookie:'session=test'}}),{status:401});
  } finally {globalThis.fetch=original;}
});


test('live Abishai relationship returns Abi, never Abishai himself', {skip: process.env.SAGE_TEST_ABISHAI !== '1'}, async()=>{
  try {
    const rows=await getBeneficiariesForEntity(780);
    assert.ok(rows.some(row=>Number(row.genEntityID)===1950), 'Expected registered beneficiary entity 1950');
    assert.ok(rows.every(row=>Number(row.ownerGenEntityID)===780), 'Every row must belong to Abishai');
    assert.ok(rows.every(row=>Number(row.genEntityID)!==780), 'The employee must not be returned as his own beneficiary');
    assert.ok(rows.every(row=>Number(row.genEntityID)!==1953), 'Workflow entity must not appear as an active beneficiary');
  } finally {await databasePool.close();}
});


test('selected beneficiaries disappear elsewhere and return when cleared',()=>{
  context.vm.beneficiaryItems=[{name:'Abi',label:'Abi'},{name:'Other',label:'Other'}];
  context.vm.config.claimUnitInputDisplayItems=[
    {claimUnitInputDisplayID:1,fieldAlias:'Name of Beneficiary 1',fieldType:'T'},
    {claimUnitInputDisplayID:2,fieldAlias:'Name of Beneficiary 2',fieldType:'T'},
    {claimUnitInputDisplayID:3,fieldAlias:'Comment',fieldType:'T'}
  ];
  const first={claimUnitInputDisplayID:1,value:'Abi'};
  const second={claimUnitInputDisplayID:2,value:null};
  const comment={claimUnitInputDisplayID:3,value:'Other'};
  context.vm.claim={claimCustomValueItems:[first,second,comment]};
  const h=helpers();
  assert.equal(h.getBeneficiaryOptions(first).some(option=>option.name==='Abi'),true);
  assert.equal(h.getBeneficiaryOptions(second).some(option=>option.name==='Abi'),false);
  assert.equal(h.getBeneficiaryOptions(second).some(option=>option.name==='Other'),true);
  first.value=null;
  assert.equal(h.getBeneficiaryOptions(second).some(option=>option.name==='Abi'),true);
  second.value='Other';
  assert.equal(h.getBeneficiaryOptions(first).some(option=>option.name==='Other'),false);
  assert.equal(h.getBeneficiaryOptions(second).some(option=>option.name==='Other'),true);
});
