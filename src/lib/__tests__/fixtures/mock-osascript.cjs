#!/usr/bin/env node
// Stands in for /usr/bin/osascript. It runs the JXA it receives on stdin in a
// vm, never sends an Apple event, and reaches a database only when
// OF_TEST_OMNI_CONTEXT names a module that exports fake Omni Automation globals.
const { jxaGlobals } = require('./jxa-globals.js');
const { runInNewContext } = require('node:vm');

let script = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { script += chunk; });
process.stdin.on('end', () => {
  try {
    const status = Number(process.env.OF_TEST_PERMISSION_STATUS || 0);
    const contextPath = process.env.OF_TEST_OMNI_CONTEXT;
    const globals = jxaGlobals((omniScript) => {
      if (!contextPath) throw new Error('Mock forbids live OmniFocus events');
      return runInNewContext(omniScript, require(contextPath).context);
    }, { permission: status });
    globals.$.NSThread = {
      sleepForTimeInterval: (seconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000),
    };
    const result = runInNewContext(script, globals);
    process.stdout.write(String(result) + '\n');
  } catch (error) {
    process.stderr.write(String(error) + '\n');
    process.exitCode = 1;
  }
});
