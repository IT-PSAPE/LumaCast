// Exercise the compiled Node-API module on the Windows build runner.
const assert = require('node:assert/strict');
const { read } = require('./build/Release/windows_figures.node');

read([process.pid, process.pid]).then(rows => {
  const self = rows.filter(row => row.pid === process.pid);
  assert.equal(self.length, 1, 'Expected one sample for the Windows build process');
  assert.ok(self[0].privateWorkingSetBytes > 0, 'Missing private working set');
  assert.ok(self[0].creationTime > 0 && self[0].cpuSeconds >= 0, 'Missing Windows process times');
});
