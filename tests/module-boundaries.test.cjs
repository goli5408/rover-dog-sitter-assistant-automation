const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const sources = ['Code', 'CalendarSync', 'CalendarTriggerMonitor', 'CalendarTriggerAuto'];
const read = name => fs.readFileSync(path.join(root, 'src', name + '.js'), 'utf8');

test('exactly one TBLCalendar core definition across deployable scripts', () => {
  const occurrences = sources.flatMap(name => {
    const count = (read(name).match(/\bvar\s+TBLCalendar\s*=/g) || []).length;
    return Array.from({length: count}, () => name);
  });
  assert.deepEqual(occurrences, ['CalendarSync'],
    'Only CalendarSync.js may declare TBLCalendar; do not paste v0.7 core into a trigger file');
});

test('top-level Calendar handlers are unique', () => {
  for (const handler of ['calendarDryRun','calendarAutoSync','calendarSafeWriteOnce','baselineCalendarBookings']) {
    const fileNames = sources.flatMap(name => {
      const count = (read(name).match(new RegExp('^function\\s+' + handler + '\\s*\\(', 'gm')) || []).length;
      return Array.from({length: count}, () => name);
    });
    assert.deepEqual(fileNames, ['CalendarSync'], handler + ' must have exactly one top-level entrypoint');
  }
});

test('trigger installer modules never implement booking creation or Notion API access', () => {
  for (const name of ['CalendarTriggerMonitor','CalendarTriggerAuto']) {
    const code = read(name);
    assert.doesNotMatch(code, /\bvar\s+TBLCalendar\s*=|function\s+createNotionBooking\s*\(|UrlFetchApp\.fetch\s*\(/);
  }
});

test('auto sync retains critical write guards', () => {
  const code = read('CalendarSync');
  for (const marker of ['TBL_AUTO_SYNC_ENABLED','TBL_AUTO_SYNC_BASELINED',
    'TBL_AUTO_SYNC_CALENDAR_BINDING','WRITE_UNCERTAIN','PENDING','tryLock(10000)']) {
    assert.ok(code.includes(marker), 'Missing safety guard: ' + marker);
  }
});

test('production build script maps modules to real spreadsheet-bound Apps Script file names', () => {
 const builder=fs.readFileSync(path.join(root,'scripts','build.cjs'),'utf8');
 for(const mapping of [
  "'Code.js': 'Code.js'",
  "'CalendarSync.js': 'CalendarSync.js'",
  "'CalendarTriggerMonitor.js': 'CalendarTrigger.js'",
  "'CalendarTriggerAuto.js': 'CalendarTriggerAuto.js'"]){
  assert.ok(builder.includes(mapping),'Missing production artifact mapping: '+mapping);
 }
 assert.doesNotMatch(read('CalendarTriggerAuto'),/^\s*var\s+TBLCalendar\s*=/m);
});

test('Forms trigger retains live repaired onFormSubmit export and public wrapper', () => {
 const code=read('Code');
 assert.match(code,/return\s*\{onFormSubmit\s*:\s*onFormSubmit\s*,/);
 assert.match(code,/^function onFormSubmit\(e\)\s*\{return TBL\.onFormSubmit\(e\);\}/m);
 assert.doesNotMatch(code,/handleFormSubmit\s*:\s*handleFormSubmit/);
});
