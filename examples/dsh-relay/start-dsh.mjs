import { spawn } from 'node:child_process';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';

const launchTokenPattern = /^[A-Za-z0-9_-]{43}$/;
const ansiSequence = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const environment = process.env;

function absolutePath(name) {
  const value = environment[name];
  if (!value || !isAbsolute(value)) throw new Error(`${name} must be an absolute path`);
  return value;
}

function privateDirectory(directory) {
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    throw new Error(`Directory must be private and owned by this user: ${directory}`);
  }
}

function openPrivateLog(path) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
  const info = fstatSync(fd);
  if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    closeSync(fd);
    throw new Error('DSH log must be a private file owned by this user');
  }
  return fd;
}

function replaceTokenFile(path, token) {
  let existing;
  try {
    existing = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (existing !== undefined) {
    try {
      const info = fstatSync(existing);
      if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600 || info.size > 44) {
        throw new Error('Refusing to replace a file that is not a private DSH launch token');
      }
      const bytes = Buffer.alloc(44);
      const length = readSync(existing, bytes, 0, bytes.length, 0);
      if (!launchTokenPattern.test(bytes.toString('utf8', 0, length).trim())) {
        throw new Error('Refusing to replace a file that is not a private DSH launch token');
      }
    } finally {
      closeSync(existing);
    }
  }

  const temporary = mkdtempSync(join(dirname(path), '.dsh-launch-'));
  const staged = join(temporary, 'token');
  try {
    writeFileSync(staged, `${token}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(staged, path);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function trustedAuthority(authority) {
  if (!/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]+)?$/i.test(authority)) {
    throw new Error('DSH_TRUSTED_HOSTS must contain comma-separated hosts or host:port pairs');
  }
  new URL(`http://${authority}/`);
  return authority;
}

function run() {
  const home = absolutePath('DSH_HOME');
  const workspace = absolutePath('DSH_WORKSPACE');
  const tokenFile = absolutePath('DSH_LAUNCH_TOKEN_FILE');
  const port = Number(environment.DSH_PORT ?? '3089');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('DSH_PORT must be between 1024 and 65535');
  }
  const trusted = (environment.DSH_TRUSTED_HOSTS ?? '')
    .split(',').map(value => value.trim()).filter(Boolean).map(trustedAuthority);
  const listener = `http://127.0.0.1:${port}/`;
  const logPath = join(home, 'relay-runtime.log');
  if (tokenFile === logPath) throw new Error('The token file and log must use different paths');

  privateDirectory(home);
  privateDirectory(dirname(tokenFile));
  mkdirSync(workspace, { mode: 0o700, recursive: true });
  const log = openPrivateLog(logPath);
  const args = [
    '--profile', 'web', '--no-open', '--host', '127.0.0.1', '--port', String(port),
    '--public-url', listener,
    ...trusted.flatMap(authority => ['--trusted-host', authority]),
  ];
  const child = spawn(environment.DSH_BIN || 'dsh', args, {
    cwd: workspace,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let failed = false;
  let stopping = false;
  let tokenWritten = false;
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream, crlfDelay: Infinity }).on('line', line => {
      const clean = line.replace(ansiSequence, '');
      const launchUrl = clean.match(/^\s*dsh web:\s+(\S+)/)?.[1];
      if (launchUrl && !tokenWritten && !failed) {
        try {
          const url = new URL(launchUrl);
          const token = url.searchParams.get('token');
          if (`${url.origin}${url.pathname}` !== listener || !launchTokenPattern.test(token ?? '')) {
            throw new Error('DSH did not announce the expected local login URL and token format');
          }
          replaceTokenFile(tokenFile, token);
          tokenWritten = true;
          process.stdout.write(`DSH Web is listening on ${listener}\n`);
        } catch (error) {
          failed = true;
          process.stderr.write(`${error.message}\n`);
          child.kill('SIGTERM');
        }
      }
      writeSync(log, launchUrl ? 'dsh web: [launch credential omitted]\n'
        : `${clean.replace(/([?&]token=)[^&\s]+/g, '$1[redacted]')}\n`);
    });
  }

  child.on('error', error => {
    failed = true;
    process.stderr.write(`Could not start DSH: ${error.code ?? 'spawn failed'}\n`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      stopping = true;
      child.kill(signal);
    });
  }
  child.on('close', (status, signal) => {
    closeSync(log);
    if (!tokenWritten && !failed && !stopping) {
      process.stderr.write(`DSH exited before announcing readiness. See the private log at ${logPath}.\n`);
    }
    process.exitCode = failed || (!stopping && (!tokenWritten || signal)) ? 1 : (status ?? 0);
  });
}

try {
  run();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
