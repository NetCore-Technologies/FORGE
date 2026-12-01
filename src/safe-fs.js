import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from 'node:fs';

/**
 * Read a bounded regular file from one already-open descriptor.
 *
 * Opening first with O_NOFOLLOW prevents a final-component symlink on platforms
 * that support it. A post-open lstat is compared to the descriptor identity for
 * platforms without O_NOFOLLOW; content is read only from the descriptor.
 */
export function readRegularFile(file, {
  label = 'File',
  minBytes = 0,
  maxBytes = Number.MAX_SAFE_INTEGER,
  encoding = null,
} = {}) {
  if (!Number.isSafeInteger(minBytes) || minBytes < 0
    || !Number.isSafeInteger(maxBytes) || maxBytes < minBytes) {
    throw new RangeError('File size bounds must be safe non-negative integers.');
  }

  const flags = constants.O_RDONLY
    | (constants.O_NOFOLLOW || 0)
    | (constants.O_NONBLOCK || 0);
  const descriptor = openSync(file, flags);

  try {
    const opened = fstatSync(descriptor, { bigint: true });
    if (!opened.isFile()) {
      throw new Error(label + ' must be a regular file, not a directory, device or FIFO.');
    }
    if (opened.size < BigInt(minBytes) || opened.size > BigInt(maxBytes)) {
      throw new Error(label + ' is empty or exceeds its configured size limit.');
    }

    // Compare the pathname only after opening; all bytes are read from descriptor.
    const current = lstatSync(file, { bigint: true });
    if (current.isSymbolicLink() || !current.isFile()
      || current.dev !== opened.dev || current.ino !== opened.ino) {
      throw new Error(label + ' changed identity or became a symbolic link while opening.');
    }

    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor, { bigint: true });
    if (!after.isFile()
      || after.dev !== opened.dev
      || after.ino !== opened.ino
      || after.size !== opened.size
      || after.mtimeNs !== opened.mtimeNs
      || after.ctimeNs !== opened.ctimeNs
      || BigInt(bytes.length) !== after.size) {
      throw new Error(label + ' changed while it was being read.');
    }

    return encoding === null ? bytes : bytes.toString(encoding);
  } finally {
    closeSync(descriptor);
  }
}
