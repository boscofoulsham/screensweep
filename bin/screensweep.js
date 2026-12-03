#!/usr/bin/env node
import { main } from '../src/cli.js';

const code = await main(process.argv.slice(2));
process.exitCode = code;
// Exit even if a stray handle (e.g. a browser pipe) is still open, without cutting off piped stdout.
setTimeout(() => process.exit(code), 200).unref();
