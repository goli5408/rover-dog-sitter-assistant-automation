const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const fixtures = require('./fixtures/sample-data.json');
const script = fs.readFileSync(path.join(__dirname, '../src/CalendarSync.js'), 'utf8');
function load() {
  const context = {console};
  vm.createContext(context);
  vm.runInContext(script, context);
  return context.TBLCalendar;
}
const app = load();
const js = (v) => JSON.parse(JSON.stringify(v));
test('fictional fixture contains no live customer records', () => {
  assert.equal(fixtures.customers.length, 2);
  assert.ok(fixtures.calendarEvents.every(e => /^fictional-event-/.test(e.id)));
});
test('parses Rover boarding calendar title', () => {
  const parsed = app.parseTitle(fixtures.calendarEvents[0].title);
  assert.equal(parsed.dog, 'Maple');
  assert.equal(parsed.owner, 'Alex Rivera');
  assert.equal(parsed.service, 'Boarding');
  assert.equal(parsed.isRequest, false);
});
test('parses Direct daycare title', () => {
  const parsed = app.parseTitle(fixtures.calendarEvents[1].title);
  assert.equal(parsed.service, 'Daycare');
});
test('request is recognized and not considered confirmed', () => {
  assert.equal(app.parseTitle(fixtures.calendarEvents[2].title).isRequest, true);
});
test('rejects unrelated personal calendar events', () => {
  assert.equal(app.parseTitle('Dentist appointment').error, 'TITLE_FORMAT');
});
test('detects explicit Direct event source', () => {
  assert.equal(app.source(fixtures.calendarEvents[1].description).source, 'Direct');
});
test('identifies Rover link without exposing real URLs', () => {
  assert.equal(app.source('Visit https://www.rover.com/example').source, 'Rover');
});
test('conflicting source labels require review', () => {
  assert.equal(app.source('https://www.rover.com/example\nSource: Direct').reason, 'SOURCE_CONFLICT');
});
test('owner surname initial is weak, not exact', () => {
  assert.equal(app.ownerComparison('Alex R.', 'Alex Rivera'), 'weak');
});
test('does not confuse distinct full customer names', () => {
  assert.equal(app.ownerComparison('Alex Rivera', 'Jordan Lane'), 'none');
});
test('all-day UTC date boundaries preserve calendar dates', () => {
  const fake = {isAllDayEvent:()=>true,getAllDayStartDate:()=>new Date('2027-03-10T00:00:00Z'),getAllDayEndDate:()=>new Date('2027-03-13T00:00:00Z')};
  const util = {formatDate:(date,tz,pattern)=>{assert.equal(tz,'UTC');return date.toISOString().slice(0,10);}};
  const context = {console,Utilities:util}; vm.createContext(context);vm.runInContext(script,context);
  const result = js(context.TBLCalendar.eventDates(fake));
  assert.deepEqual(result,{kind:'ALL_DAY',start:'2027-03-10',end:'2027-03-12',startTime:'',endTime:'',endExclusive:'2027-03-13'});
});


function timedEvent(title,start,end,description='',id='fictional-confirmed-01'){
 return {getTitle:()=>title,getDescription:()=>description,getId:()=>id,
   isAllDayEvent:()=>false,getStartTime:()=>new Date(start),getEndTime:()=>new Date(end),
   isRecurringEvent:()=>false};
}
function requestEvent(title,description,start='2027-01-15',exclusiveEnd='2027-01-20'){
 return {getTitle:()=>title,getDescription:()=>description,getId:()=> 'fictional-request-01',
  isAllDayEvent:()=>true,getAllDayStartDate:()=>new Date(start+'T00:00:00Z'),
  getAllDayEndDate:()=>new Date(exclusiveEnd+'T00:00:00Z')};
}
function withDates(){
 const context={console,Utilities:{formatDate:(d,tz,pattern)=>{
   if(tz==='UTC')return d.toISOString().slice(0,10);
   const dt=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(d);
   const obj=Object.fromEntries(dt.map(p=>[p.type,p.value]));
   const date=obj.year+'-'+obj.month+'-'+obj.day;
   if(pattern==='yyyy-MM-dd')return date;
   // These test fixtures are January (PST); do not use this utility for arbitrary offsets.
   return date+'T'+obj.hour+':'+obj.minute+':'+obj.second+'-08:00';
 }}};
 vm.createContext(context);vm.runInContext(script,context);return context.TBLCalendar;
}
const roverApp=withDates();
const requestDescription='Fictional Faye F. has sent you a booking request Boarding 4 nights Juniper (85 lbs, German Shepherd Dog) Starts Friday, January 15 from 8:30 AM Ends Tuesday, January 19 from 8:30 AM https://www.rover.com/account/conversations/FICTIONAL/';
const confirmed=timedEvent('Juniper: Boarding','2027-01-15T16:30:00Z','2027-01-19T16:30:00Z','https://r.rover.com/fictional');
const request=requestEvent('Juniper: Boarding request',requestDescription);
test('Rover simple title is recognized without owner',()=>{
 const p=app.parseTitle('Juniper: Boarding');
 assert.equal(p.dog,'Juniper');assert.equal(p.owner,'');assert.equal(p.service,'Boarding');
 assert.equal(p.roverSimple,true);assert.equal(p.isRequest,false);
});
test('Rover simple request title is recognized but never confirmed',()=>{
 const p=app.parseTitle('Juniper: Boarding request');
 assert.equal(p.isRequest,true);assert.equal(p.roverSimple,true);
});
test('request description extracts precise local booking times',()=>{
 const d=roverApp.requestDetails(requestDescription,roverApp.eventDates(request));
 assert.equal(d.owner,'Fictional Faye F.');
 assert.equal(d.start,'2027-01-15T08:30');
 assert.equal(d.end,'2027-01-19T08:30');
});
test('confirmed booking resolves one matching Rover request',()=>{
 const result=roverApp.resolveRoverOwner(confirmed,app.parseTitle(confirmed.getTitle()),[{event:request}]);
 assert.equal(result.parsed.owner,'Fictional Faye F.');
 assert.equal(result.parsed.dog,'Juniper');
});
test('missing request blocks anonymous Rover booking',()=>{
 const result=roverApp.resolveRoverOwner(confirmed,app.parseTitle(confirmed.getTitle()),[]);
 assert.equal(result.reason,'MATCHING_ROVER_REQUEST_MISSING');
});
test('multiple matching requests block auto-create',()=>{
 const result=roverApp.resolveRoverOwner(confirmed,app.parseTitle(confirmed.getTitle()),[{event:request},{event:request}]);
 assert.equal(result.reason,'MULTIPLE_MATCHING_ROVER_REQUESTS');
});
test('one-minute difference blocks request association',()=>{
 const different=timedEvent('Juniper: Boarding','2027-01-15T16:31:00Z','2027-01-19T16:30:00Z');
 const result=roverApp.resolveRoverOwner(different,app.parseTitle(different.getTitle()),[{event:request}]);
 assert.equal(result.reason,'MATCHING_ROVER_REQUEST_MISSING');
});
test('wrong animal name or service blocks pairing',()=>{
 for(const title of ['Clover: Boarding','Juniper: Daycare']){
  const other=timedEvent(title,'2027-01-15T16:30:00Z','2027-01-19T16:30:00Z');
  assert.equal(roverApp.resolveRoverOwner(other,app.parseTitle(title),[{event:request}]).reason,'MATCHING_ROVER_REQUEST_MISSING');
 }
});
test('request cannot become a booking by itself',()=>{
 const result=roverApp.resolvePair(request,{requests:[{event:request}]},'Rover');
 assert.equal(result.reason,'REQUEST_NOT_CONFIRMED');
});
test('short Rover title on Direct calendar is rejected',()=>{
 const result=roverApp.resolvePair(confirmed,{requests:[{event:request}]},'Direct');
 assert.equal(result.reason,'ROVER_TITLE_OUTSIDE_ROVER_CALENDAR');
});
test('missing owner in Notion remains review, not auto-create',()=>{
 const result=roverApp.resolvePair(confirmed,{requests:[{event:request}],pets:[],customers:[],aliases:[]},'Rover');
 assert.equal(result.state,'NEEDS_REVIEW');
 assert.equal(result.reason,'PET_NOT_FOUND');
});
test('request date mismatch is detected',()=>{
 const wrong='Fictional Faye F. has sent you a booking request Boarding Starts Friday, January 16 from 8:30 AM Ends Tuesday, January 19 from 8:30 AM';
 assert.equal(roverApp.requestDetails(wrong,roverApp.eventDates(request)).error,'REQUEST_DATES_MISMATCH');
});

test('new event with valid post-baseline creation timestamp is eligible for further checks',()=>{
 const event={getDateCreated:()=>new Date('2026-11-10T00:00:00Z')};
 assert.equal(app.creationDecision(event,'2026-11-09T00:00:00Z'),'NEW');
});
test('preexisting event is protected from automatic creation',()=>{
 const event={getDateCreated:()=>new Date('2026-11-08T23:00:00Z')};
 assert.equal(app.creationDecision(event,'2026-11-09T00:00:00Z'),'BASELINE');
});
test('unverifiable iCal creation timestamps must enter review',()=>{
 for(const event of [{}, {getDateCreated:()=>null},
    {getDateCreated:()=>new Date('invalid')},
    {getDateCreated:()=> '2026-11-10T00:00:00Z'}]){
  assert.equal(app.creationDecision(event,'2026-11-09T00:00:00Z'),'REVIEW');
 }
 assert.equal(app.creationDecision({getDateCreated:()=>new Date('2026-11-10T00:00:00Z')},''),'REVIEW');
});

test('Rover finalized all-day booking matches unique all-day request by date',()=>{
 const finalized=requestEvent('Juniper: Boarding','https://www.rover.com/example');
 const result=roverApp.resolveRoverOwner(finalized,app.parseTitle(finalized.getTitle()),[{event:request}]);
 assert.equal(result.parsed.owner,'Fictional Faye F.');
 assert.equal(result.parsed.dog,'Juniper');
});
test('all-day booking without clock times still validates request owner and date range',()=>{
 const finalized=requestEvent('Juniper: Boarding','');
 const noTimes=requestEvent('Juniper: Boarding request',
  'Fictional Faye F. has sent you a booking request Boarding 4 nights Juniper');
 const details=roverApp.requestDetails(noTimes.getDescription(),roverApp.eventDates(noTimes));
 assert.equal(details.owner,'Fictional Faye F.');
 assert.equal(details.dateOnly,true);
 const result=roverApp.resolveRoverOwner(finalized,app.parseTitle(finalized.getTitle()),[{event:noTimes}]);
 assert.equal(result.parsed.owner,'Fictional Faye F.');
});
test('all-day booking rejects mismatched request end day',()=>{
 const finalized=requestEvent('Juniper: Boarding','');
 const different=requestEvent('Juniper: Boarding request',requestDescription,'2027-01-15','2027-01-21');
 const result=roverApp.resolveRoverOwner(finalized,app.parseTitle(finalized.getTitle()),[{event:different}]);
 assert.equal(result.reason,'MATCHING_ROVER_REQUEST_MISSING');
});
test('all-day booking still rejects multiple matching requests',()=>{
 const finalized=requestEvent('Juniper: Boarding','');
 const result=roverApp.resolveRoverOwner(finalized,app.parseTitle(finalized.getTitle()),[{event:request},{event:request}]);
 assert.equal(result.reason,'MULTIPLE_MATCHING_ROVER_REQUESTS');
});
test('all-day Rover booking with one request still requires verified pet owner',()=>{
 const finalized=requestEvent('Juniper: Boarding','');
 const result=roverApp.resolvePair(finalized,
   {requests:[{event:request}],customers:[],pets:[],aliases:[]},'Rover');
 assert.equal(result.state,'NEEDS_REVIEW');
 assert.equal(result.reason,'PET_NOT_FOUND');
});
test('all-day booking does not accept request description with conflicting explicit dates',()=>{
 const finalized=requestEvent('Juniper: Boarding','');
 const conflict=requestEvent('Juniper: Boarding request',
  'Fictional Faye F. has sent you a booking request Boarding Starts Friday, January 16 from 8:30 AM Ends Tuesday, January 19 from 8:30 AM');
 const result=roverApp.resolveRoverOwner(finalized,app.parseTitle(finalized.getTitle()),[{event:conflict}]);
 assert.equal(result.reason,'MATCHING_ROVER_REQUEST_MISSING');
});


function customer(id,name){
 return {id,properties:{Name:{type:'title',title:[{plain_text:name}]}}};
}
function dog(id,name,owners){
 return {id,properties:{Name:{type:'title',title:[{plain_text:name}]},
  'Dog Parent(s)':{relation:owners.map(x=>({id:x}))}}};
}
const idA='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const idB='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const idC='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const idD='dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const identityCtx=(customers,pets)=>({customers,pets,aliases:[],requests:[]});
test('Rover first name plus surname initial matches unique linked first-only intake owner',()=>{
 const ev=timedEvent('Clover / Faye L.: Boarding','2027-01-15T16:30:00Z','2027-01-19T16:30:00Z');
 const result=roverApp.resolvePair(ev,identityCtx([customer(idA,'Faye')],[dog(idB,'Clover',[idA])]),'Rover');
 assert.equal(result.state,'MATCHED');
 assert.equal(result.customer.id,idA);
});
test('Rover first name and initial supports case and whitespace variations',()=>{
 const ev=timedEvent('Clover / fAyE   l.: Boarding','2027-01-15T16:30:00Z','2027-01-19T16:30:00Z');
 assert.equal(roverApp.resolvePair(ev,identityCtx([customer(idA,'Faye')],[dog(idB,'Clover',[idA])]),'Rover').state,'MATCHED');
});
test('Rover inferred identity rejects same-named dogs',()=>{
 const ev=timedEvent('Clover / Faye L.: Boarding','2027-01-15T16:30:00Z','2027-01-19T16:30:00Z');
 const result=roverApp.resolvePair(ev,identityCtx([customer(idA,'Faye')],[dog(idB,'Clover',[idA]),dog(idC,'Clover',[idA])]),'Rover');
 assert.equal(result.state,'NEEDS_REVIEW');
});
test('Rover inferred identity rejects more than one dog parent',()=>{
 const ev=timedEvent('Clover / Faye L.: Boarding','2027-01-15T16:30:00Z','2027-01-19T16:30:00Z');
 const result=roverApp.resolvePair(ev,identityCtx([customer(idA,'Faye'),customer(idD,'Nora')],[dog(idB,'Clover',[idA,idD])]),'Rover');
 assert.equal(result.state,'NEEDS_REVIEW');
});
test('Rover inferred identity rejects duplicate first-only customer profiles',()=>{
 const ev=timedEvent('Clover / Faye L.: Boarding','2027-01-15T16:30:00Z','2027-01-19T16:30:00Z');
 const result=roverApp.resolvePair(ev,identityCtx([customer(idA,'Faye'),customer(idD,'Faye')],[dog(idB,'Clover',[idA])]),'Rover');
 assert.equal(result.state,'NEEDS_REVIEW');
});
test('Rover inferred identity rejects unrelated linked customer',()=>{
 const ev=timedEvent('Clover / Faye L.: Boarding','2027-01-15T16:30:00Z','2027-01-19T16:30:00Z');
 const result=roverApp.resolvePair(ev,identityCtx([customer(idA,'Faye'),customer(idD,'Nora')],[dog(idB,'Clover',[idD])]),'Rover');
 assert.equal(result.state,'NEEDS_REVIEW');
});
test('Rover inferred identity rejects calendar owner not in exact First Initial. form',()=>{
 for(const owner of ['Faye Lane','Faye L','Faye L. Extra','Fran L.']){
  const ev=timedEvent('Clover / '+owner+': Boarding','2027-01-15T16:30:00Z','2027-01-19T16:30:00Z');
  const result=roverApp.resolvePair(ev,identityCtx([customer(idA,'Faye')],[dog(idB,'Clover',[idA])]),'Rover');
  assert.equal(result.state,'NEEDS_REVIEW',owner);
 }
});
test('Direct booking never uses Rover first name plus initial inference',()=>{
 const ev=timedEvent('Clover / Faye L.: Boarding','2027-01-15T16:30:00Z','2027-01-19T16:30:00Z','Source: Direct');
 const result=roverApp.resolvePair(ev,identityCtx([customer(idA,'Faye')],[dog(idB,'Clover',[idA])]),'Direct');
 assert.equal(result.state,'NEEDS_REVIEW');
 assert.equal(result.reason,'OWNER_ALIAS_UNVERIFIED');
});
