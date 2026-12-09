const fs = require('fs');
const path = require('path');
const os = require('os');
const core = require('@actions/core');
const exec = require('@actions/exec');

async function setupVeracodeCli() {
  try {
    const isWindows = process.platform === 'win32';
    const cliDir = path.join(os.tmpdir(), 'veracode-cli');

    // Create temp directory
    if (!fs.existsSync(cliDir)) {
      fs.mkdirSync(cliDir, { recursive: true });
    }

    core.info(`Veracode CLI directory: ${cliDir}`);

    // Determine which binary to download based on platform
    const tarFileName = 'veracode-cli_2.58.0_linux_x86.tar.gz';
    const zipFileName = 'veracode-cli_2.58.0_windows_x86.zip';
    const fileName = isWindows ? zipFileName : tarFileName;

    // Clone the main veracode repo to get the CLI files
    core.info(`Cloning Veracode repo to get CLI binaries...`);
    const tempRepoDir = path.join(os.tmpdir(), 'veracode-repo');

    if (fs.existsSync(tempRepoDir)) {
      fs.rmSync(tempRepoDir, { recursive: true, force: true });
    }

    // Clone with sparse checkout to get only helper/cli folder
    await exec.exec('git', ['clone', '--depth', '1', '--filter=blob:none', '--sparse',
      'https://github.com/AnjiOrg/veracode.git', tempRepoDir], {
      cwd: os.tmpdir()
    });

    await exec.exec('git', ['sparse-checkout', 'set', 'helper/cli'], {
      cwd: tempRepoDir
    });

    const sourceCliFile = path.join(tempRepoDir, 'helper', 'cli', fileName);

    if (!fs.existsSync(sourceCliFile)) {
      throw new Error(`CLI file not found at ${sourceCliFile}`);
    }

    core.info(`Extracting ${fileName}...`);
    const destCliFile = path.join(cliDir, fileName);
    fs.copyFileSync(sourceCliFile, destCliFile);

    if (isWindows) {
      // Extract ZIP on Windows
      await exec.exec('powershell', ['-NoProfile', '-Command',
        `Expand-Archive -Path "${destCliFile}" -DestinationPath "${cliDir}"`]);
    } else {
      // Extract TAR.GZ on Linux/Mac
      await exec.exec('tar', ['-xzf', destCliFile, '-C', cliDir]);
    }

    core.info(`Veracode CLI extracted to ${cliDir}`);

    // Clean up temp repo
    fs.rmSync(tempRepoDir, { recursive: true, force: true });

    return cliDir;
  } catch (error) {
    core.error(`Failed to setup Veracode CLI: ${error.message}`);
    throw error;
  }
}

module.exports = setupVeracodeCli;
