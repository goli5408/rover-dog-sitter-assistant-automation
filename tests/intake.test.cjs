const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(__dirname + '/../src/Code.js','utf8');
const context = {console};
vm.createContext(context);
vm.runInContext(source,context);
const m = context.TBL._test;
const customer = (id,name,phone) => ({id,properties:{Name:{type:'title',title:[{plain_text:name}]},Phone:{type:'phone_number',phone_number:phone}}});
const pet = (id,name,parents) => ({id,properties:{Name:{type:'title',title:[{plain_text:name}]},'Dog Parent(s)':{relation:parents.map(id=>({id}))}}});
test('normalizes US phone and name',()=>{
 assert.equal(m.normalizePhone('+1 (415) 555-1212'),'4155551212');
 assert.equal(m.normalizeName('  Alex   Rivera '),'alex rivera');
});
test('matches unique existing customer',()=>{
 let c=customer('one','Alex Rivera','415-555-1212');
 assert.equal(m.findCustomer([c],'alex rivera','(415) 555-1212').record.id,'one');
});
test('refuses name/phone disagreement',()=>{
 let c=customer('one','Alex Rivera','415-555-1212');
 assert.match(m.findCustomer([c],'Someone Else','415-555-1212').review,/name conflict/);
 assert.match(m.findCustomer([c],'Alex Rivera','650-555-0101').review,/phone conflict/);
});
test('refuses multiple customers',()=>{
 let rows=[customer('one','Alex','4155551212'),customer('two','Alex','6505551000')];
 assert.match(m.findCustomer(rows,'Alex','4155551212').review,/Multiple/);
});
test('matches dog only within owner relation',()=>{
 let c=customer('one','Alex','4155551212');
 assert.equal(m.findPet([pet('d1','Maple',['one'])],c,'maple').record.id,'d1');
 assert.match(m.findPet([pet('d2','Maple',['two'])],c,'maple').review,/another/);
});
test('rich text splits to Notion per-object character limit',()=>{
 const parts=m.richText('x'.repeat(3700));
 assert.equal(parts.length,3);
 assert.ok(parts.every(x=>x.text.content.length<=2000));
});
test('v3 Dog Profile schema only contains approved seven properties',()=>{
 const schema=m.dogProfileSchema();
 assert.deepEqual(Object.keys(schema).sort(),[
  'Name','Dog Parent(s)','Gender','Age','Breed','Files & media','Intake Status'
 ].sort());
 assert.equal(schema.Age,'number');
 assert.equal(schema['Files & media'],'files');
 assert.equal(schema['Intake Status'],'select');
});
test('v3 does not write care instructions or per-booking belongings into Dog Profile',()=>{
 const src=fs.readFileSync(__dirname + '/../src/Code.js','utf8');
 assert.ok(!src.includes('INTAKE_FIELDS'));
 assert.ok(!src.includes('Items to Bring'));
 assert.ok(!src.includes('structuredCare('));
 assert.ok(!src.includes('careConflicts('));
 assert.match(src,/function createPet\(name, customerId, cfg\)/);
 assert.match(src,/function updatePet\(id, cfg\)/);
});
test('completed prior intake records cannot replay after schema upgrade',()=>{
 const src=fs.readFileSync(__dirname + '/../src/Code.js','utf8');
 assert.match(src,/previous && previous\.state === 'COMPLETED'/);
 assert.doesNotMatch(src,/previous\.version === SCHEMA_VERSION\) return \{state:'SKIPPED'/);
 assert.match(src,/prev\.version===SCHEMA_VERSION/);
});
test('communication preference maps to Customer select, not pet',()=>{
 assert.equal(m.customerPreference({'Communication Style':'Minimal'}),'Minimal');
 assert.equal(m.customerPreference({'Communication Style':'Random option'}),'');
});

test('new customer gets phone during creation; no existing-owner phone patch',()=>{
 assert.equal(m.phoneUpdateDecision([],null,null,'New Owner','4155551212').update,false);
});
test('existing owner missing phone is safe to fill only with matching linked pet',()=>{
 const c=customer('c1','Alex Smith',null);
 const p=pet('pet1','Maple',['c1']);
 const match=m.findCustomer([c],'Alex Smith','4155551212');
 assert.equal(match.record.id,'c1');
 assert.equal(m.phoneUpdateDecision([c],c,p,'Alex Smith','+1 (415) 555-1212').update,true);
});
test('existing owner with same phone requires no update',()=>{
 const c=customer('c1','Alex Smith','4155551212');
 const p=pet('pet1','Maple',['c1']);
 assert.equal(m.phoneUpdateDecision([c],c,p,'Alex Smith','4155551212').update,false);
});
test('existing phone conflict is flagged and never overwritten',()=>{
 const c=customer('c1','Alex Smith','4155551212');
 const p=pet('pet1','Maple',['c1']);
 assert.match(m.phoneUpdateDecision([c],c,p,'Alex Smith','6505550000').review,/phone conflict/);
 assert.match(m.findCustomer([c],'Alex Smith','6505550000').review,/phone conflict/);
});
test('matching owner name alone never authorizes missing phone update',()=>{
 const c=customer('c1','Alex Smith',null);
 assert.match(m.phoneUpdateDecision([c],c,null,'Alex Smith','4155551212').review,/Unverified/);
 assert.match(m.phoneUpdateDecision([c],c,pet('p2','Maple',['c2']),'Alex Smith','4155551212').review,/Unverified/);
});
test('cannot fill missing phone if another customer already uses it',()=>{
 const c=customer('c1','Alex Smith',null);
 const other=customer('c2','Other Owner','4155551212');
 const p=pet('p1','Maple',['c1']);
 assert.match(m.phoneUpdateDecision([c,other],c,p,'Alex Smith','4155551212').review,/another customer/);
 assert.match(m.findCustomer([c,other],'Alex Smith','4155551212').review,/Multiple/);
});
test('ambiguous duplicate customer names remain blocked',()=>{
 const c1=customer('c1','Alex Smith',null),c2=customer('c2','Alex Smith',null);
 assert.match(m.findCustomer([c1,c2],'Alex Smith','4155551212').review,/Multiple/);
});

test('fictional fixture requires exact identity, phone and test marker',()=>{
 const valid={"Dog's name":"MapleTest","Owner's name":"Jordan Testwell",
  "Phone number":"202-555-0147",
  Other:"TEST SUBMISSION — Fictional data for Dog Profile v3 validation. Entered directly in Google Sheet, not through Google Form."};
 assert.equal(m.fictionalTestRow(valid),true);
 assert.equal(m.fictionalTestRow({...valid,"Dog's name":"AnotherDog"}),false);
 assert.equal(m.fictionalTestRow({...valid,"Phone number":"202-555-0199"}),false);
 assert.equal(m.fictionalTestRow({...valid,Other:""}),false);
});
test('fictional create blocks any preexisting matching customer or dog',()=>{
 const form={"Dog's name":"MapleTest","Owner's name":"Jordan Testwell",
  "Phone number":"2025550147",
  Other:"TEST SUBMISSION — Fictional data for Dog Profile v3 validation."};
 assert.equal(m.fictionalPreflight(form,[],[]).allowed,true);
 assert.equal(m.fictionalPreflight(form,[customer('one','Jordan Testwell','2025550147')],[]).allowed,false);
 assert.equal(m.fictionalPreflight(form,[customer('one','Another Name','2025550147')],[]).allowed,false);
 assert.equal(m.fictionalPreflight(form,[],[pet('one','MapleTest',[])]).allowed,false);
});
test('manual fictional write requires explicit properties and does not disable global dry run',()=>{
 const src=fs.readFileSync(__dirname + '/../src/Code.js','utf8');
 assert.match(src,/TEST_CREATE_CONFIRM/);
 assert.match(src,/TEST_CREATE_SPREADSHEET_ID/);
 assert.match(src,/TEST_CREATE_ROW/);
 assert.match(src,/CREATE_FICTIONAL_PAIR_ONCE/);
 assert.match(src,/!cfg\.dryRun \|\| props\.getProperty\('DRY_RUN'\)!=='true'/);
 assert.match(src,/props\.deleteProperty\('TEST_CREATE_CONFIRM'\)/);
 assert.match(src,/writeLedger\(ledger,key,row,'PENDING'/);
 assert.match(src,/writeLedger\(ledger,key,row,'WRITE_UNCERTAIN'/);
 assert.match(src,/if \(fictionalTestRow\(form\)\) return \{state:'SKIPPED'/);
 assert.match(src,/function testCreateFictionalDogOnce\(\) \{return TBL\.testCreateFictionalDogOnce\(\);\}/);
});

test('real intake single-write acceptance is row-identity bound and keeps global dry run on',()=>{
 const source=fs.readFileSync(__dirname+'/../src/Code.js','utf8');
 assert.match(source,/function testWriteApprovedIntakeOnce\(\)/);
 assert.match(source,/APPROVED_SPREADSHEET_ID/);
 assert.match(source,/APPROVED_TIMESTAMP/);
 assert.match(source,/APPROVED_OWNER/);
 assert.match(source,/APPROVED_DOG/);
 assert.match(source,/APPROVED_PHONE/);
 assert.match(source,/APPROVED_ROW/);
 assert.match(source,/WRITE_APPROVED_INTAKE_ONCE/);
 assert.match(source,/props\.deleteProperty\('APPROVED_WRITE_CONFIRM'\)/);
 assert.match(source,/writeLedger\(ledger,key,row,'PENDING'/);
 assert.match(source,/writeLedger\(ledger,key,row,'WRITE_UNCERTAIN'/);
 assert.match(source,/if\(foundOwners\.length \|\| foundPets\.length\)/);
 assert.match(source,/if\(prev && prev\.state==='COMPLETED'\)/);
 assert.match(source,/function testWriteApprovedIntakeOnce\(\) \{return TBL\.testWriteApprovedIntakeOnce\(\);\}/);
});
