// The engine's entry point (DESIGN.md 2, 4.19): `node engine/cli.mjs <subcommand> [--flag value ...]`. This file is
// a preflight kept to syntax that Node.js 12 and later parse (no top-level await, no optional chaining, no static
// import), so an old Node prints a clear NODE_TOO_OLD document instead of a syntax error. Only then does it load
// main.mjs and run it with the real environment and clock.

var REQUIRED_MAJOR = 22;

function printLine(text) {
  process.stdout.write(text + '\n');
}

function nodeMajor() {
  var match = /^(\d+)\./.exec(String(process.versions && process.versions.node));
  return match === null ? 0 : Number(match[1]);
}

if (nodeMajor() < REQUIRED_MAJOR) {
  printLine(
    JSON.stringify({
      ok: false,
      error: {
        code: 'NODE_TOO_OLD',
        message:
          'This project needs Node.js 22 or newer; this computer has ' +
          String(process.versions && process.versions.node) +
          '. Install the current LTS from https://nodejs.org and run the command again.',
      },
    }),
  );
  process.exitCode = 3;
} else {
  // main() prints the one document and catches every error of the command it runs; an error escaping later (a stray
  // promise or timer) is a bug: it gets exit 70 and no output, so no second document, stack or key can be printed.
  var markInternal = function () {
    process.exitCode = 70;
  };
  process.on('uncaughtException', markInternal);
  process.on('unhandledRejection', markInternal);
  import('./main.mjs')
    .then(function (engine) {
      return engine.main(process.argv.slice(2), {
        env: process.env,
        cwd: process.cwd(),
        stdout: process.stdout,
        now: Date.now,
      });
    })
    .then(
      function (code) {
        if (process.exitCode !== 70) process.exitCode = code;
      },
      function () {
        printLine(
          JSON.stringify({
            ok: false,
            command: null,
            error: {
              code: 'INTERNAL',
              message: 'The planner engine could not start (an internal error in its files). Nothing was changed.',
            },
          }),
        );
        process.exitCode = 70;
      },
    );
}
