export function previewStoragePrefix(): string {
  if (process.env.VERCEL_ENV !== 'preview') return '';
  const namespace = process.env.DEEPSIDE_PREVIEW_STORAGE_NAMESPACE;
  if (!namespace || !/^[a-z][a-z0-9-]{7,63}$/.test(namespace)) {
    throw new Error('Preview storage isolation is not configured.');
  }
  return `preview:${namespace}:`;
}

export function isolatedRedisCommand(command: Array<string | number>, prefix: string): Array<string | number> {
  if (!prefix) return command;
  const key = (value: string | number) => {
    if (typeof value !== 'string' || !value || value.startsWith('preview:')) throw new Error('Invalid logical Preview storage key.');
    return `${prefix}${value}`;
  };
  const name = String(command[0]).toUpperCase();
  if (['GET', 'SET', 'HGET', 'HGETALL'].includes(name)) return [command[0], key(command[1]), ...command.slice(2)];
  if (name === 'DEL') return [command[0], ...command.slice(1).map(key)];
  if (name === 'PING') return command;
  if (name === 'EVAL' || name === 'EVAL_RO') {
    const count = Number(command[2]);
    if (!Number.isSafeInteger(count) || count < 1 || command.length < 3 + count) throw new Error('Explicit Preview Lua keys required.');
    return [...command.slice(0, 3), ...command.slice(3, 3 + count).map(key), ...command.slice(3 + count)];
  }
  if (name === 'SCAN') {
    const match = command.indexOf('MATCH');
    if (match < 0 || match + 1 >= command.length) throw new Error('Scoped Preview scan required.');
    return [...command.slice(0, match + 1), key(command[match + 1]), ...command.slice(match + 2)];
  }
  throw new Error('Unsupported Preview Redis command.');
}

export function logicalScanResult(result: unknown, prefix: string): unknown {
  if (!prefix) return result;
  if (!Array.isArray(result) || result.length !== 2 || !Array.isArray(result[1])
    || !result[1].every(key => typeof key === 'string' && key.startsWith(prefix))) throw new Error('Invalid isolated Preview scan result.');
  return [result[0], result[1].map((key: string) => key.slice(prefix.length))];
}