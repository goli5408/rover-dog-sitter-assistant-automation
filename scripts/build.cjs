const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'dist');
fs.mkdirSync(out, {recursive:true});

// These are the EXACT existing filenames in the spreadsheet-bound Apps Script.
// Never keep the production v0.7 Calendar core in CalendarTriggerAuto.gs.
const productionFiles = {
  'Code.js': 'Code.js',
  'CalendarSync.js': 'CalendarSync.js',
  'CalendarTriggerMonitor.js': 'CalendarTrigger.js',
  'CalendarTriggerAuto.js': 'CalendarTriggerAuto.js'
};
for (const [source,dest] of Object.entries(productionFiles)) {
  fs.copyFileSync(path.join(root,'src',source),path.join(out,dest));
}
fs.copyFileSync(path.join(root,'appsscript.json'),path.join(out,'appsscript.json'));
console.log('Created dist/ with the exact five production Apps Script file names; NOT deployed.');
