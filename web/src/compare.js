// One comparison for every parity test. Values must have the same JSON type and structure,
// strings and booleans must be equal, and numbers must be finite and equal to one part in a
// billion. Returns the paths that differ.

const kind = (value) => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);

export function differences(actual, wanted, path = "$", out = []) {
  if (kind(actual) !== kind(wanted)) {
    out.push(`${path}: ${kind(actual)} != ${kind(wanted)}`);
  } else if (typeof wanted === "number") {
    const tolerance = Math.max(1e-9 * Math.abs(wanted), 1e-12);
    if (!Number.isFinite(actual) || !Number.isFinite(wanted) || !(Math.abs(actual - wanted) <= tolerance)) {
      out.push(`${path}: ${actual} != ${wanted}`);
    }
  } else if (Array.isArray(wanted)) {
    if (actual.length !== wanted.length) out.push(`${path}: length ${actual.length} != ${wanted.length}`);
    else wanted.forEach((item, i) => differences(actual[i], item, `${path}[${i}]`, out));
  } else if (kind(wanted) === "object") {
    for (const key of new Set([...Object.keys(wanted), ...Object.keys(actual)])) {
      differences(actual[key], wanted[key], `${path}.${key}`, out);
    }
  } else if (actual !== wanted) {
    out.push(`${path}: ${JSON.stringify(actual)} != ${JSON.stringify(wanted)}`);
  }
  return out;
}
