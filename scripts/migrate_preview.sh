#!/usr/bin/env bash
set -euo pipefail

node -e "
const fs = require('fs');
const path = require('path');
const dir = path.join(process.cwd(), 'scripts', 'migrations');
if (!fs.existsSync(dir)) { console.log('Sem migrations.'); process.exit(0); }
const files = fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort();
console.log('Migrations planejadas:');
files.forEach(f => console.log(' - ' + f));
"
