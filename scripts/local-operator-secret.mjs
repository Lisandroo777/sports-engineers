import { execFileSync } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';
import { ReadStream } from 'node:tty';

const transferKey = 'DEEPSIDE_LOCAL_OPERATOR_SECRET';

export function validateOperatorSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(secret)) {
    throw new Error('LOCAL_OPERATOR_SECRET_INVALID_NO_SPEND');
  }
  return secret;
}

export function runtimeEnvironment(environment) {
  const secret = validateOperatorSecret(environment.PAID_RESEARCH_OPERATOR_SECRET);
  return { ...environment, [transferKey]: secret, VERCEL_TELEMETRY_DISABLED: '1' };
}

export function restoreOperatorSecret(environment) {
  const secret = environment[transferKey];
  delete environment[transferKey];
  if (secret !== undefined) environment.PAID_RESEARCH_OPERATOR_SECRET = validateOperatorSecret(secret);
}

export function promptOperatorSecret(input = process.stdin, output = process.stdout) {
  if (input !== process.stdin || output !== process.stdout || !input.isTTY || !output.isTTY) {
    throw new Error('HIDDEN_OPERATOR_PROMPT_REQUIRES_DIRECT_TERMINAL');
  }
  let descriptor;
  let savedState;
  let terminal;
  const stty = (...args) => execFileSync('/bin/stty', args, {
    stdio: [descriptor, 'pipe', 'pipe'], encoding: 'utf8', timeout: 2000,
  }).trim();
  try {
    descriptor = openSync('/dev/tty', 'r+');
    savedState = stty('-g');
    stty('raw', '-echo', '-echonl');
    const flags = new Set(stty('-a').split(/[\s;]+/));
    if (!flags.has('-echo') || !flags.has('-echonl') || flags.has('echo') || flags.has('echonl')) {
      throw new Error('echo verification failed');
    }
    terminal = new ReadStream(descriptor);
  } catch {
    if (descriptor !== undefined) {
      try { if (savedState) stty(savedState); }
      catch { process.exitCode = 1; }
      closeSync(descriptor);
    }
    throw new Error('HIDDEN_OPERATOR_PROMPT_NOECHO_UNAVAILABLE_NO_SPEND');
  }
  return new Promise((resolve, reject) => {
    let value = '';
    let completed = false;
    let submitting = false;
    let failure;
    let quietTimer;
    const signalHandlers = new Map();
    const cleanup = () => {
      clearTimeout(quietTimer);
      process.removeListener('exit', onExit);
      for (const [signal, handler] of signalHandlers) process.removeListener(signal, handler);
      terminal.removeListener('data', onData);
      terminal.removeListener('end', onEnd);
      terminal.removeListener('error', onEnd);
      terminal.pause();
      let restored = true;
      try { stty(savedState); }
      catch { restored = false; process.exitCode = 1; }
      try { writeSync(descriptor, '\n'); } catch { restored = false; }
      terminal.destroy();
      return restored;
    };
    const finish = error => {
      if (completed) return;
      completed = true;
      const restored = cleanup();
      const secret = value;
      value = '';
      if (!restored) reject(new Error('HIDDEN_OPERATOR_PROMPT_RESTORE_FAILED_NO_SPEND'));
      else if (error) reject(error);
      else {
        try { resolve(validateOperatorSecret(secret)); }
        catch (failure) { reject(failure); }
      }
    };
    const onExit = () => { if (!completed) { completed = true; value = ''; cleanup(); } };
    const onEnd = () => finish(new Error('HIDDEN_OPERATOR_PROMPT_CLOSED_NO_SPEND'));
    const settle = () => {
      clearTimeout(quietTimer);
      quietTimer = setTimeout(() => finish(failure), 250);
    };
    const onData = chunk => {
      for (const character of chunk) {
        if (submitting) {
          failure ??= new Error('HIDDEN_OPERATOR_PROMPT_TRAILING_INPUT_NO_SPEND');
          value = '';
          continue;
        }
        if (character === 3 || character === 4) {
          failure = new Error('HIDDEN_OPERATOR_PROMPT_CANCELLED_NO_SPEND');
          value = '';
          submitting = true;
        } else if (character === 13 || character === 10) submitting = true;
        else if (character === 127 || character === 8) value = value.slice(0, -1);
        else if (character >= 33 && character <= 126 && value.length < 4096) value += String.fromCharCode(character);
        else {
          failure = new Error('LOCAL_OPERATOR_SECRET_INVALID_NO_SPEND');
          value = '';
          submitting = true;
        }
      }
      if (submitting) settle();
    };
    process.once('exit', onExit);
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']) {
      const handler = () => {
        finish(new Error('HIDDEN_OPERATOR_PROMPT_CANCELLED_NO_SPEND'));
        process.kill(process.pid, signal);
      };
      signalHandlers.set(signal, handler);
      process.once(signal, handler);
    }
    terminal.on('data', onData);
    terminal.once('end', onEnd);
    terminal.once('error', onEnd);
    try {
      writeSync(descriptor, 'Enter private research authorization (hidden; direct terminal only): ');
      terminal.resume();
    } catch { onEnd(); }
  });
}