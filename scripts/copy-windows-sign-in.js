#!/usr/bin/env node
// Copies the Windows files of @azure/msal-node-runtime next to the bundle. They show the Windows sign-in
// window (AZURE_DEVOPS_AUTH_TYPE=interactive). The package looks for them in windows/<arch> beside its
// own code, which in the bundle is dist/. Other systems use the browser, so their files stay out.
// Usage: node scripts/copy-windows-sign-in.js <output folder>

const fs = require('fs');
const path = require('path');

const output = process.argv[2];
if (!output) {
  console.error('Usage: node scripts/copy-windows-sign-in.js <output folder>');
  process.exit(1);
}
const source = path.join(path.dirname(require.resolve('@azure/msal-node-runtime')), 'windows');
for (const arch of ['x64', 'arm64']) {
  fs.cpSync(path.join(source, arch), path.join(output, arch), { recursive: true });
}
console.log(`Copied the Windows sign-in files to ${output}`);
