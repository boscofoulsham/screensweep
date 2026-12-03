#!/usr/bin/env node
import { main } from '../src/cli.js';

// `screensweep … | head` closes stdout early: stop quietly instead of crashing with EPIPE.
process.stdout.on('error', (e) => {
  if (e.code === 'EPIPE') process.exit(process.exitCode ?? 0);
  throw e;
});

const code = await main(process.argv.slice(2));
process.exitCode = code;
// Exit even if a stray handle (e.g. a browser pipe) is still open, without cutting off piped stdout.
setTimeout(() => process.exit(code), 200).unref();
