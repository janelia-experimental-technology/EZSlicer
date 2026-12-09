// The engine packages integrations.json pins (an entry's "package", at its "builtWith" version): the one
// place that says which version of an engine Hangar installs, next to the version the update feed
// compares with.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const INTEGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'integrations.json');

export function readIntegrations(file = INTEGRATIONS) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
}

// { name, label, version, asset, url, sha256, size, exe, source, license } for installPackage (engines/install.js).
export function enginePackage(id, { file = INTEGRATIONS, name = id, readyFile } = {}) {
  const item = readIntegrations(file).integrations.find((x) => x.id === id);
  if (!item?.package) throw new Error(`integrations.json has no package for ${id}`);
  const version = String(item.builtWith).replace(/^v(?=\d)/, '');
  return Object.freeze({ name, label: item.name, version, from: 'GitHub', readyFile, ...item.package });
}
