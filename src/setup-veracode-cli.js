const fs = require('fs');
const path = require('path');
const os = require('os');
const core = require('@actions/core');
const exec = require('@actions/exec');

async function setupVeracodeCli() {
  try {
    const isWindows = process.platform === 'win32';
    const cliDir = path.join(os.tmpdir(), 'veracode-cli');

    if (!fs.existsSync(cliDir)) {
      fs.mkdirSync(cliDir, { recursive: true });
    }

    core.info(`Veracode CLI directory: ${cliDir}`);

    const fileName = isWindows ? 'veracode-cli_2.58.0_windows_x86.zip' : 'veracode-cli_2.58.0_linux_x86.tar.gz';
    const destCliFile = path.join(cliDir, fileName);

    // Download using curl with GitHub token (handles LFS files properly)
    const downloadUrl = `https://raw.githubusercontent.com/AnjiOrg/veracode/main/helper/cli/${fileName}`;
    core.info(`Downloading ${fileName} from ${downloadUrl}...`);

    const curlArgs = ['-L', '-f', downloadUrl, '-o', destCliFile];

    // Add GitHub token for authentication if available
    const token = process.env.GITHUB_TOKEN;
    if (token) {
      curlArgs.push('-H', `Authorization: token ${token}`);
    }

    let curlOutput = '';
    const curlExitCode = await exec.exec('curl', curlArgs, {
      listeners: {
        stdout: (data) => { curlOutput += data.toString(); },
        stderr: (data) => { curlOutput += data.toString(); }
      },
      ignoreReturnCode: true
    });

    if (curlExitCode !== 0) {
      throw new Error(`curl download failed with exit code ${curlExitCode}. Output: ${curlOutput}`);
    }

    if (!fs.existsSync(destCliFile) || fs.statSync(destCliFile).size === 0) {
      throw new Error(`Failed to download CLI file - file does not exist or is empty`);
    }

    const fileSize = fs.statSync(destCliFile).size;
    core.info(`Downloaded ${fileName} (${(fileSize / 1024 / 1024).toFixed(2)} MB)`);

    core.info(`Extracting ${fileName}...`);

    if (isWindows) {
      await exec.exec('powershell', ['-NoProfile', '-Command',
        `Expand-Archive -Path "${destCliFile}" -DestinationPath "${cliDir}"`]);
    } else {
      await exec.exec('tar', ['-xzf', destCliFile, '-C', cliDir]);
    }

    core.info(`Veracode CLI extracted to ${cliDir}`);
    return cliDir;
  } catch (error) {
    core.error(`Failed to setup Veracode CLI: ${error.message}`);
    throw error;
  }
}

module.exports = setupVeracodeCli;
