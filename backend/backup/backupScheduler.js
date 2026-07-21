const { spawn } = require('child_process');
const path = require('path');

function startBackupScheduler() {
  const script = path.join(process.cwd(), 'backend/tools/backup/backupService.js');
  const child = spawn('node', [script], { stdio: 'inherit', env: process.env });
  return child;
}

module.exports = { startBackupScheduler };


