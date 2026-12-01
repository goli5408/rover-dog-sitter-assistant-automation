/**
 * The Barking Lot — Google Forms → Notion intake synchronization.
 * Bind this Apps Script project to the Google Form *response spreadsheet*.
 * Do not publish customer responses or credentials to source control.
 */
var TBL = (function () {
  'use strict';
  var VERSION = '2025-09-03';
  var LOG_TAB = '_Intake Sync Log';
  var REQUIRED = ["Timestamp", "Dog's name", "Phone number", "Owner's name"];
  // v3: Google Form / Sheet remains the care-instructions system of record.
  // This sync only maintains customer identity, dog identity and intake status.
  // No age, gender, breed or media values are inferred from questionnaire answers.
  var SCHEMA_VERSION = 'identity-v3';
  var DOG_PROFILE_SCHEMA = {Name:'title', 'Dog Parent(s)':'relation',
    Gender:'select', Age:'number', Breed:'rich_text',
    'Files & media':'files', 'Intake Status':'select'};
  var COMM_PREF = {'standard':'Standard','more frequent':'More frequent','minimal':'Minimal'};
  function config() {
    var p = PropertiesService.getScriptProperties();
    var token = p.getProperty('NOTION_TOKEN');
    var customerId = p.getProperty('CUSTOMERS_DATA_SOURCE_ID');
    var dogId = p.getProperty('DOGS_DATA_SOURCE_ID');
    if (!token || !customerId || !dogId) throw new Error('Missing NOTION_TOKEN / CUSTOMERS_DATA_SOURCE_ID / DOGS_DATA_SOURCE_ID in Script Properties.');
    return {token: token, customers: customerId, dogs: dogId,
      dryRun: p.getProperty('DRY_RUN') !== 'false',
      sheetName: p.getProperty('FORM_SHEET_NAME') || 'Form Responses 1'};
  }
  function notion(method, path, body, cfg) {
    var url = 'https://api.notion.com/v1' + path;
    var options = {method: method, muteHttpExceptions: true, headers: {
      'Authorization': 'Bearer ' + cfg.token,
      'Notion-Version': VERSION,
      'Content-Type': 'application/json'
    }};
    if (body !== null && typeof body !== 'undefined') options.payload = JSON.stringify(body);
    for (var attempt = 0; attempt < 4; attempt++) {
      var response = UrlFetchApp.fetch(url, options);
      var code = response.getResponseCode();
      var raw = response.getContentText();
      if (code >= 200 && code < 300) return JSON.parse(raw);
      if ((code === 429 || code >= 500) && attempt < 3) {
        Utilities.sleep(Math.min(8000, 1000 * Math.pow(2, attempt)));
        continue;
      }
      // Do not log API bodies, which may contain personally identifiable information.
      throw new Error('Notion HTTP ' + code + ' on ' + method + ' ' + path.split('?')[0]);
    }
  }
  function allRows(sourceId, cfg) {
    var result = [], cursor = null;
    do {
      var req = {page_size: 100};
      if (cursor) req.start_cursor = cursor;
      var page = notion('post', '/data_sources/' + sourceId + '/query', req, cfg);
      result = result.concat(page.results || []);
      cursor = page.has_more ? page.next_cursor : null;
      if (result.length > 10000) throw new Error('Too many Notion records; paginate through a dedicated queue.');
    } while (cursor);
    return result;
  }
  function plain(prop) {
    if (!prop) return '';
    var val = prop[prop.type] || prop.title || prop.rich_text || [];
    if (Array.isArray(val)) return val.map(function (x) {return x.plain_text || (x.text && x.text.content) || '';}).join('');
    return val && typeof val === 'object' ? (val.name || '') : String(val || '');
  }
  function normalizeName(s) {
    return String(s || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
  }
  function normalizePhone(s) {
    var digits = String(s || '').replace(/\D/g, '');
    if (digits.length === 11 && digits.charAt(0) === '1') digits = digits.slice(1);
    return digits;
  }
  function matchesName(a, b) {return !!normalizeName(a) && normalizeName(a) === normalizeName(b);}
  function relationIds(prop) {return (prop && prop.relation || []).map(function (x) {return x.id;});}
  function findCustomer(customers, ownerName, phone) {
    var pn = normalizePhone(phone), nm = normalizeName(ownerName);
    var hits = customers.filter(function (c) {
      var cp = normalizePhone(plain(c.properties.Phone));
      var cn = normalizeName(plain(c.properties.Name));
      return (pn && cp && pn === cp) || (nm && cn && nm === cn);
    });
    if (hits.length > 1) return {review: 'Multiple possible customer records'};
    if (!hits.length) return {record: null};
    var rec = hits[0], storedPhone = normalizePhone(plain(rec.properties.Phone));
    var storedName = normalizeName(plain(rec.properties.Name));
    if (pn && storedPhone && pn !== storedPhone) return {review: 'Customer phone conflict'};
    if (nm && storedName && nm !== storedName) return {review: 'Customer name conflict'};
    return {record: rec};
  }
  // A blank phone can be filled only when the named Customer and their existing
  // linked Pet are an unambiguous match. A same-name Customer alone is insufficient.
  function phoneUpdateDecision(customers, customer, matchedPet, ownerName, incomingPhone) {
    if (!customer) return {update:false}; // New Customers receive Phone on creation.
    var current = normalizePhone(plain(customer.properties.Phone));
    var incoming = normalizePhone(incomingPhone);
    if (!/^\d{10}$/.test(incoming)) return {review:'Invalid submitted phone'};
    if (current) {
      if (current !== incoming) return {review:'Customer phone conflict'};
      return {update:false};
    }
    if (!matchesName(plain(customer.properties.Name),ownerName) ||
        !matchedPet || relationIds(matchedPet.properties['Dog Parent(s)']).indexOf(customer.id) === -1)
      return {review:'Unverified customer identity for missing phone'};
    var otherOwnerUsesPhone = customers.some(function (c) {
      return c.id !== customer.id && normalizePhone(plain(c.properties.Phone)) === incoming;
    });
    if (otherOwnerUsesPhone) return {review:'Submitted phone belongs to another customer'};
    return {update:true,phone:incoming};
  }
  function findPet(pets, customer, petName) {
    var nameMatches = pets.filter(function (p) {return matchesName(plain(p.properties.Name), petName);});
    if (!customer) {
      // Avoid creating a duplicate for an existing dog, even if the customer record is missing.
      if (nameMatches.length) return {review:'Pet with this name already exists; customer relationship needs review'};
      return {record:null};
    }
    var own = nameMatches.filter(function (p) {return relationIds(p.properties['Dog Parent(s)']).indexOf(customer.id) !== -1;});
    if (own.length > 1) return {review:'Duplicate pet records for this customer'};
    if (own.length === 1) return {record:own[0]};
    if (nameMatches.length) return {review:'A pet with the same name belongs to another or unlinked customer'};
    return {record:null};
  }
  function formMap(sheet, rowNumber) {
    var width = sheet.getLastColumn();
    var headers = sheet.getRange(1,1,1,width).getDisplayValues()[0];
    var values = sheet.getRange(rowNumber,1,1,width).getDisplayValues()[0];
    var valuesByHeader = {};
    headers.forEach(function (h,i) {if (h) valuesByHeader[h.trim()] = values[i] || '';});
    REQUIRED.forEach(function (h) {if (!headers.includes(h)) throw new Error('Missing form question: ' + h);});
    return valuesByHeader;
  }
  function customerPreference(form) {
    var value = String(form['Communication Style'] || '').trim().toLowerCase();
    return COMM_PREF[value] || '';
  }
  function richText(content) {
    var out = [], limit = 1800;
    // Notion rich text individual text objects must be <= 2000 characters.
    for (var i = 0; i < content.length; i += limit)
      out.push({type:'text', text:{content:content.slice(i,i+limit)}});
    if (!out.length) out.push({type:'text',text:{content:'Not recorded'}});
    if (out.length > 100) throw new Error('Questionnaire exceeds Notion rich text limit');
    return out;
  }
  function title(value) {return {title:richText(value)};}
  function textProp(value) {return {rich_text:richText(value)};}
  function createCustomer(name, phone, preference, cfg) {
    var props = {Name:title(name), Phone:{phone_number:phone}};
    if (preference) props['Communication Preference'] = {select:{name:preference}};
    return notion('post', '/pages', {parent:{type:'data_source_id', data_source_id:cfg.customers},
      properties:props}, cfg);
  }
  function createPet(name, customerId, cfg) {
    var properties = {Name:title(name),'Dog Parent(s)':{relation:[{id:customerId}]},
      'Intake Status':{select:{name:'Completed'}}};
    return notion('post','/pages',{parent:{type:'data_source_id',data_source_id:cfg.dogs}, properties:properties},cfg);
  }
  function updatePet(id, cfg) {
    var properties = {'Intake Status':{select:{name:'Completed'}}};
    return notion('patch','/pages/' + id,{properties:properties},cfg);
  }
  function updateCustomerDetails(id, phone, preference, cfg) {
    var properties = {};
    if (phone) properties.Phone = {phone_number:phone};
    if (preference) properties['Communication Preference'] = {select:{name:preference}};
    if (!Object.keys(properties).length) return null;
    return notion('patch','/pages/' + id,{properties:properties},cfg);
  }
  function statusPet(id, name, cfg) {
    return notion('patch','/pages/' + id,{properties:{'Intake Status':{select:{name:name}}}},cfg);
  }
  function fingerprint(s) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8);
    return bytes.map(function (b) {return ('0' + (b & 255).toString(16)).slice(-2);}).join('');
  }
  function logSheet(ss) {
    var sh = ss.getSheetByName(LOG_TAB);
    if (!sh) {
      sh = ss.insertSheet(LOG_TAB);
      sh.getRange(1,1,1,7).setValues([['Response key','Sheet row','State','Reason (no PII)','Updated at','Notion pet page ID','Schema version']]);
      sh.setFrozenRows(1);
      sh.hideSheet();
    }
    if (!sh.getRange(1,7).getValue()) sh.getRange(1,7).setValue('Schema version');
    return sh;
  }
  function ledgerEntry(sh, key) {
    var rows = sh.getLastRow() - 1;
    if (!rows) return null;
    var cells = sh.getRange(2,1,rows,7).getValues();
    for (var i = 0; i < cells.length; i++) if (cells[i][0] === key) return {row:i+2,state:cells[i][2],version:cells[i][6]};
    return null;
  }
  function writeLedger(sh, key, row, state, reason, petId) {
    var existing = ledgerEntry(sh,key);
    var dest = existing ? existing.row : sh.getLastRow()+1;
    sh.getRange(dest,1,1,7).setValues([[key,row,state,reason || '',new Date(),petId || '',SCHEMA_VERSION]]);
  }
  function processRow(rowNumber, opts) {
    opts = opts || {};
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(30000)) throw new Error('Could not acquire synchronization lock');
    try {
      var cfg = config();
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sh = ss.getSheetByName(cfg.sheetName);
      if (!sh) throw new Error('Form response sheet not found');
      if (!rowNumber || rowNumber < 2 || rowNumber > sh.getLastRow()) throw new Error('Invalid response row');
      var form = formMap(sh,rowNumber);
      // Fictional fixture is excluded from normal form submission and retry workflows.
      if (fictionalTestRow(form)) return {state:'SKIPPED',reason:'Fictional test fixture excluded from normal intake'};
      var key = fingerprint(ss.getId()+'|'+sh.getSheetId()+'|'+rowNumber+'|'+form.Timestamp);
      var ledger = logSheet(ss);
      var previous = ledgerEntry(ledger,key);
      // Completed legacy versions stay completed; a schema upgrade must never replay historical submissions.
      if (previous && previous.state === 'COMPLETED') return {state:'SKIPPED',reason:'Already processed'};
      var owner = String(form["Owner's name"] || '').trim();
      var pet = String(form["Dog's name"] || '').trim();
      var phone = String(form['Phone number'] || '').trim();
      if (!owner || !pet || normalizePhone(phone).length < 10) {
        writeLedger(ledger,key,rowNumber,'NEEDS_REVIEW','Missing owner / pet / valid phone');
        return {state:'NEEDS_REVIEW',reason:'Incomplete identifying information'};
      }
      var customers = allRows(cfg.customers,cfg);
      var pets = allRows(cfg.dogs,cfg);
      var ownerMatch = findCustomer(customers,owner,phone);
      if (ownerMatch.review) {
        writeLedger(ledger,key,rowNumber,'NEEDS_REVIEW',ownerMatch.review);
        return {state:'NEEDS_REVIEW',reason:ownerMatch.review};
      }
      var petMatch = findPet(pets,ownerMatch.record,pet);
      if (petMatch.review) {
        writeLedger(ledger,key,rowNumber,'NEEDS_REVIEW',petMatch.review);
        return {state:'NEEDS_REVIEW',reason:petMatch.review};
      }
      var pref = customerPreference(form);
      var existing = petMatch.record;
      var phonePlan = phoneUpdateDecision(customers,ownerMatch.record,existing,owner,phone);
      if (phonePlan.review) {
        writeLedger(ledger,key,rowNumber,'NEEDS_REVIEW',phonePlan.review,existing ? existing.id : '');
        return {state:'NEEDS_REVIEW',reason:phonePlan.review};
      }
      // One-off test cannot create customer/pet, and cannot target a different pet.
      if (opts.existingPetOnly) {
        if (!existing || !ownerMatch.record || !opts.expectedPetId || existing.id.replace(/-/g, '').toLowerCase() !== opts.expectedPetId)
          throw new Error('TEST_WRITE_BLOCKED: response does not match the approved existing pet ID');
      }
      var conflicts = [];
      var storedPref = ownerMatch.record ? plain(ownerMatch.record.properties['Communication Preference']).trim() : '';
      if (pref && storedPref && pref !== storedPref) conflicts.push('Communication Preference');
      if (conflicts.length) {
        // Record just the field names, never the sensitive form answers.
        if (!cfg.dryRun && !opts.existingPetOnly && existing) statusPet(existing.id,'Needs Review',cfg);
        writeLedger(ledger,key,rowNumber,cfg.dryRun?'DRY_RUN':'NEEDS_REVIEW',
          'Conflicting fields: '+conflicts.join(', '),existing ? existing.id : '');
        return {state:cfg.dryRun?'DRY_RUN':'NEEDS_REVIEW',reason:'Existing structured information differs'};
      }
      // One-off testing is deliberately pet-only: no changes to Customers.
      // An owner phone fill must wait for a separately reviewed normal sync.
      if (opts.existingPetOnly && phonePlan.update) {
        writeLedger(ledger,key,rowNumber,'NEEDS_REVIEW','Customer phone update requires normal sync',existing ? existing.id : '');
        return {state:'NEEDS_REVIEW',reason:'Customer phone update requires normal sync'};
      }
      if (cfg.dryRun) {
        writeLedger(ledger,key,rowNumber,'DRY_RUN',
          phonePlan.update ? 'Validated intake; existing customer phone would be filled; no Notion writes' :
          'Validated identity-only intake v3; no Notion writes',existing ? existing.id : '');
        return {state:'DRY_RUN',operation:existing?'update':'create',customer:ownerMatch.record?'existing':'new',phoneAction:phonePlan.update?'fill':'none'};
      }
      var customer = ownerMatch.record || createCustomer(owner,phone,pref,cfg);
      var petResult = existing ? updatePet(existing.id,cfg) : createPet(pet,customer.id,cfg);
      // Apply safe phone fill and communication preference to Customers in one PATCH.
      // Keep already-recorded nonblank phones unchanged.
      if (ownerMatch.record && (phonePlan.update || (pref && !storedPref)))
        updateCustomerDetails(customer.id,phonePlan.update?phonePlan.phone:null,pref && !storedPref?pref:null,cfg);
      writeLedger(ledger,key,rowNumber,'COMPLETED',phonePlan.update ?
        'Identity-only intake v3 synchronized; verified blank customer phone filled' :
        'Identity-only intake v3 synchronized',petResult.id);
      return {state:'COMPLETED',operation:existing?'update':'create',phoneAction:phonePlan.update?'filled':'none'};
    } finally {lock.releaseLock();}
  }
  function onFormSubmit(e) {
    if (!e || !e.range) throw new Error('Use an installable spreadsheet On form submit trigger.');
    if (e.range.getSheet().getName() !== config().sheetName) return;
    try {return processRow(e.range.getRow());}
    catch(err) {console.error('Intake sync failed; inspect execution and retry. Error: '+String(err.message||err));throw err;}
  }
  function dryRunLatest() {
    var cfg=config();
    var sh=SpreadsheetApp.getActiveSpreadsheet().getSheetByName(cfg.sheetName);
    if (!cfg.dryRun) throw new Error('Set DRY_RUN=true before running dryRunLatest');
    return processRow(sh.getLastRow());
  }
  // Deliberate ONE-TIME write test of the latest response to an ALREADY EXISTING pet.
  // Requires explicit Script Properties; never creates a customer or pet. Not a trigger.
  function testWriteLatest() {
    var cfg = config();
    if (cfg.dryRun) throw new Error('Set DRY_RUN=false ONLY after validating the latest response.');
    var props = PropertiesService.getScriptProperties();
    var expected = String(props.getProperty('TEST_WRITE_PET_ID') || '').trim().replace(/-/g, '').toLowerCase();
    var confirm = props.getProperty('TEST_WRITE_CONFIRM');
    if (!/^[a-f0-9]{32}$/.test(expected) || confirm !== 'WRITE_LATEST_INTAKE_ONCE')
      throw new Error('TEST_WRITE_BLOCKED: set TEST_WRITE_PET_ID and TEST_WRITE_CONFIRM in Script Properties.');
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(cfg.sheetName);
    if (!sh || sh.getLastRow() < 2) throw new Error('No form responses to test');
    // Consume the approval before attempting any Notion write; prevents accidental repeats.
    props.deleteProperty('TEST_WRITE_CONFIRM');
    var result = processRow(sh.getLastRow(), {existingPetOnly:true, expectedPetId:expected});
    console.log('testWriteLatest outcome: ' + result.state + ' (no personal data logged)');
    return result;
  }
  // Manual, one-time production-scope test for a strictly fictional pair.
  // Intentionally works while global DRY_RUN=true: the ordinary form trigger
  // remains read-only throughout. Never attach this function to a trigger.
  function fictionalTestRow(form) {
    return normalizeName(form["Dog's name"])==='mapletest' &&
      normalizeName(form["Owner's name"])==='jordan testwell' &&
      normalizePhone(form['Phone number'])==='2025550147' &&
      String(form.Other||'').indexOf(
        'TEST SUBMISSION — Fictional data for Dog Profile v3 validation.')===0;
  }
  function fictionalPreflight(form, customers, pets) {
    if(!fictionalTestRow(form))return {allowed:false,reason:'TEST_ROW_IDENTITY_MISMATCH'};
    // Fail closed even if an existing customer has the same name OR phone, or
    // an existing dog has the same name with a different owner.
    var ownerHits=customers.filter(function(c){
      return matchesName(plain(c.properties.Name),form["Owner's name"]) ||
        normalizePhone(plain(c.properties.Phone))==='2025550147';
    });
    var dogHits=pets.filter(function(p){
      return matchesName(plain(p.properties.Name),form["Dog's name"]);
    });
    if(ownerHits.length || dogHits.length)
      return {allowed:false,reason:'FICTIONAL_PROFILE_ALREADY_EXISTS'};
    return {allowed:true};
  }
  function testCreateFictionalDogOnce() {
    var lock=LockService.getScriptLock();
    if(!lock.tryLock(30000))throw new Error('TEST_CREATE_BLOCKED: sync lock unavailable');
    try {
      var cfg=config(), props=PropertiesService.getScriptProperties();
      var ss=SpreadsheetApp.getActiveSpreadsheet();
      var row=Number(props.getProperty('TEST_CREATE_ROW'));
      var expectedSpreadsheet=String(props.getProperty('TEST_CREATE_SPREADSHEET_ID')||'').trim();
      var confirmation=props.getProperty('TEST_CREATE_CONFIRM');
      // No environment-wide live writes: every ordinary sync must remain dry.
      if(!cfg.dryRun || props.getProperty('DRY_RUN')!=='true')
        throw new Error('TEST_CREATE_BLOCKED: DRY_RUN must remain explicitly true');
      if(confirmation!=='CREATE_FICTIONAL_PAIR_ONCE' ||
         !Number.isInteger(row) || row<2 || !expectedSpreadsheet ||
         ss.getId()!==expectedSpreadsheet)
        throw new Error('TEST_CREATE_BLOCKED: row, spreadsheet, or one-time approval invalid');
      // Consume approval before attempting any external side effects.
      props.deleteProperty('TEST_CREATE_CONFIRM');
      var sh=ss.getSheetByName(cfg.sheetName);
      if(!sh || row>sh.getLastRow())
        throw new Error('TEST_CREATE_BLOCKED: response row missing');
      var form=formMap(sh,row);
      if(!fictionalTestRow(form))
        throw new Error('TEST_CREATE_BLOCKED: fictional row identity or marker differs');
      var key=fingerprint(ss.getId()+'|'+sh.getSheetId()+'|'+row+'|'+form.Timestamp);
      var ledger=logSheet(ss), previous=ledgerEntry(ledger,key);
      if(previous && previous.state==='COMPLETED')
        return {state:'SKIPPED',reason:'Already processed'};
      if(previous && ['PENDING','WRITE_UNCERTAIN'].indexOf(previous.state)!==-1)
        throw new Error('TEST_CREATE_BLOCKED: previous uncertain write requires manual reconciliation');
      var customers=allRows(cfg.customers,cfg), pets=allRows(cfg.dogs,cfg);
      var preflight=fictionalPreflight(form,customers,pets);
      if(!preflight.allowed)
        return {state:'BLOCKED',reason:preflight.reason};
      var preference=customerPreference(form);
      // Mark pending BEFORE the first POST, preventing automatic replay after
      // a partial/ambiguous API success. Never retry a failed POST here.
      writeLedger(ledger,key,row,'PENDING','FICTIONAL_TEST_WRITE_IN_PROGRESS','');
      try {
        var customer=createCustomer(form["Owner's name"],normalizePhone(form['Phone number']),preference,cfg);
        if(!customer || !customer.id)throw new Error('Customer create response uncertain');
        var dog=createPet(form["Dog's name"],customer.id,cfg);
        if(!dog || !dog.id)throw new Error('Dog create response uncertain');
        writeLedger(ledger,key,row,'COMPLETED','FICTIONAL_TEST_PAIR_CREATED',dog.id);
        return {state:'COMPLETED',operation:'create',customer:'created',dog:'created',
          customerPageId:customer.id,dogPageId:dog.id};
      } catch(err) {
        writeLedger(ledger,key,row,'WRITE_UNCERTAIN','FICTIONAL_TEST_MANUAL_RECONCILIATION_REQUIRED','');
        // No automatic retry: a Customer may exist even if the Dog POST failed.
        throw new Error('TEST_CREATE_WRITE_UNCERTAIN: manually inspect Notion before further action');
      }
    } finally {lock.releaseLock();}
  }
  // One-time, explicit new-customer intake validation. This function may write
  // while the global form-submit pipeline stays DRY_RUN=true. Never a trigger.
  function testWriteApprovedIntakeOnce() {
    var lock=LockService.getScriptLock();
    if(!lock.tryLock(30000))throw new Error('APPROVED_WRITE_BLOCKED: lock unavailable');
    try {
      var cfg=config(), props=PropertiesService.getScriptProperties();
      var ss=SpreadsheetApp.getActiveSpreadsheet();
      var row=Number(props.getProperty('APPROVED_ROW'));
      var expectedSpreadsheet=String(props.getProperty('APPROVED_SPREADSHEET_ID')||'').trim();
      var stamp=String(props.getProperty('APPROVED_TIMESTAMP')||'').trim();
      var owner=String(props.getProperty('APPROVED_OWNER')||'').trim();
      var pet=String(props.getProperty('APPROVED_DOG')||'').trim();
      var phone=normalizePhone(props.getProperty('APPROVED_PHONE'));
      if(props.getProperty('DRY_RUN')!=='true' || !cfg.dryRun)
        throw new Error('APPROVED_WRITE_BLOCKED: keep DRY_RUN explicitly true');
      if(props.getProperty('APPROVED_WRITE_CONFIRM')!=='WRITE_APPROVED_INTAKE_ONCE' ||
         expectedSpreadsheet!==ss.getId() || !Number.isInteger(row) || row<2 ||
         !stamp || !owner || !pet || !/^\\d{10}$/.test(phone))
        throw new Error('APPROVED_WRITE_BLOCKED: missing or invalid one-time authorization');
      // Consume approval before any external read/write.
      props.deleteProperty('APPROVED_WRITE_CONFIRM');
      var sh=ss.getSheetByName(cfg.sheetName);
      if(!sh || row>sh.getLastRow())throw new Error('APPROVED_WRITE_BLOCKED: row unavailable');
      var form=formMap(sh,row);
      if(fictionalTestRow(form) ||
         /TEST SUBMISSION/i.test(String(form.Other||'')) ||
         String(form.Timestamp||'').trim()!==stamp ||
         String(form["Owner's name"]||'').trim()!==owner ||
         String(form["Dog's name"]||'').trim()!==pet ||
         normalizePhone(form['Phone number'])!==phone)
        throw new Error('APPROVED_WRITE_BLOCKED: row identity or timestamp mismatch');
      var key=fingerprint(ss.getId()+'|'+sh.getSheetId()+'|'+row+'|'+form.Timestamp);
      var ledger=logSheet(ss), prev=ledgerEntry(ledger,key);
      if(prev && prev.state==='COMPLETED')return {state:'SKIPPED',reason:'Already processed'};
      if(prev && (prev.state==='PENDING' || prev.state==='WRITE_UNCERTAIN'))
        throw new Error('APPROVED_WRITE_BLOCKED: uncertain prior write; inspect Notion');
      var customers=allRows(cfg.customers,cfg), pets=allRows(cfg.dogs,cfg);
      var foundOwners=customers.filter(function(x){
        return matchesName(plain(x.properties.Name),owner) ||
          normalizePhone(plain(x.properties.Phone))===phone;
      });
      var foundPets=pets.filter(function(x){
        return matchesName(plain(x.properties.Name),pet);
      });
      if(foundOwners.length || foundPets.length)
        return {state:'BLOCKED',reason:'Customer or dog already exists; inspect existing records'};
      writeLedger(ledger,key,row,'PENDING','APPROVED_SINGLE_WRITE_IN_PROGRESS','');
      try {
        var customer=createCustomer(owner,phone,customerPreference(form),cfg);
        if(!customer || !customer.id)throw new Error('Customer creation response uncertain');
        var dog=createPet(pet,customer.id,cfg);
        if(!dog || !dog.id)throw new Error('Dog creation response uncertain');
        writeLedger(ledger,key,row,'COMPLETED','APPROVED_SINGLE_WRITE_CREATED',dog.id);
        return {state:'COMPLETED',operation:'create',customerPageId:customer.id,dogPageId:dog.id};
      }catch(err){
        writeLedger(ledger,key,row,'WRITE_UNCERTAIN',
          'APPROVED_SINGLE_WRITE_MANUAL_RECONCILIATION_REQUIRED','');
        throw new Error('APPROVED_WRITE_UNCERTAIN: manually inspect Notion before retry');
      }
    }finally{lock.releaseLock();}
  }
  function retryPending() {
    var cfg=config(),ss=SpreadsheetApp.getActiveSpreadsheet();
    var sh=ss.getSheetByName(cfg.sheetName);
    var ledger=logSheet(ss), count=0;
    // Max 10 rows/run to stay within Google Apps Script execution limits.
    for (var row=2;row<=sh.getLastRow()&&count<10;row++) {
      var f=formMap(sh,row);
      var key=fingerprint(ss.getId()+'|'+sh.getSheetId()+'|'+row+'|'+f.Timestamp);
      var prev=ledgerEntry(ledger,key);
      // Prevent automatic replay of unlogged legacy form responses after v3 cutover.
      // Only explicitly dry-run, v3-versioned rows may be retried here.
      if (prev && prev.state==='DRY_RUN' && prev.version===SCHEMA_VERSION) {processRow(row);count++;}
    }
    return count;
  }
  function installTrigger() {
    var cfg=config();
    var ss=SpreadsheetApp.getActiveSpreadsheet();
    // Do not duplicate triggers.
    var triggers=ScriptApp.getProjectTriggers();
    var exists=triggers.some(function(t){return t.getHandlerFunction()==='onFormSubmit';});
    if(!exists) ScriptApp.newTrigger('onFormSubmit').forSpreadsheet(ss).onFormSubmit().create();
    logSheet(ss);
    return 'Trigger ready. DRY_RUN='+cfg.dryRun;
  }
  function testConnection() {
    var cfg=config();
    var c=notion('get','/data_sources/'+cfg.customers,null,cfg);
    var d=notion('get','/data_sources/'+cfg.dogs,null,cfg);
    ['Name','Phone','Communication Preference'].forEach(function(k){if(!c.properties[k])throw new Error('Customer schema missing '+k);});
    Object.keys(DOG_PROFILE_SCHEMA).forEach(function(k){
      if(!d.properties[k] || d.properties[k].type!==DOG_PROFILE_SCHEMA[k])
        throw new Error('Pet v3 schema missing/type mismatch: '+k);
    });
    return 'Connection and schema OK. DRY_RUN='+cfg.dryRun;
  }
  return {onFormSubmit:onFormSubmit, dryRunLatest:dryRunLatest,testWriteLatest:testWriteLatest,retryPending:retryPending,
    installTrigger:installTrigger,testConnection:testConnection,testCreateFictionalDogOnce:testCreateFictionalDogOnce,testWriteApprovedIntakeOnce:testWriteApprovedIntakeOnce,
    _test:{findCustomer:findCustomer,findPet:findPet,normalizeName:normalizeName,
      normalizePhone:normalizePhone,fictionalTestRow:fictionalTestRow,fictionalPreflight:fictionalPreflight,dogProfileSchema:function(){return Object.assign({},DOG_PROFILE_SCHEMA);},customerPreference:customerPreference,richText:richText,phoneUpdateDecision:phoneUpdateDecision}};
})();

// Apps Script menu-visible handlers must be top-level functions.
function onFormSubmit(e) {return TBL.onFormSubmit(e);}
function dryRunLatest() {return TBL.dryRunLatest();}
function testWriteLatest() {return TBL.testWriteLatest();}
function retryPending() {return TBL.retryPending();}
function installTrigger() {return TBL.installTrigger();}
function testConnection() {return TBL.testConnection();}

/** Manual one-time fictional Customer + Dog Profile creation. Never a trigger. */
function testCreateFictionalDogOnce() {return TBL.testCreateFictionalDogOnce();}

/** Manual single approved real intake. Never attach as a trigger. */
function testWriteApprovedIntakeOnce() {return TBL.testWriteApprovedIntakeOnce();}
