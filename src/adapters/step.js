export function makeVerificationStep(adapter, check, command, args, {
  shell = false,
  timeoutMs = 120_000,
} = {}) {
  return {
    adapter,
    name: adapter + ':' + check,
    command,
    args,
    shell,
    timeoutMs,
  };
}
