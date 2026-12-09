const fs = require('fs');
const path = require('path');
const os = require('os');
const core = require('@actions/core');
const exec = require('@actions/exec');
const https = require('https');

async function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(destPath);
    https.get(url, (response) => {
      if (response.statusCode === 302 || response.statusCode === 301) {
        // Follow redirect
        downloadFile(response.headers.location, destPath).then(resolve).catch(reject);
        return;
      }
      if (response.statusCode !== 200) {
        reject(new Error(`Download failed with status ${response.statusCode}`));
        return;
      }
      response.pipe(file);
      file.on('finish', () => {
        file.close();
        resolve();
      });
    }).on('error', (err) => {
      fs.unlink(destPath, () => {});
      reject(err);
    });
  });
}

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
    const fileName = isWindows ? 'veracode-cli_2.58.0_windows_x86.zip' : 'veracode-cli_2.58.0_linux_x86.tar.gz';
    const destCliFile = path.join(cliDir, fileName);

    // Download CLI binary from GitHub raw content
    const downloadUrl = `https://raw.githubusercontent.com/AnjiOrg/veracode/main/helper/cli/${fileName}`;

    core.info(`Downloading Veracode CLI from ${downloadUrl}...`);
    try {
      await downloadFile(downloadUrl, destCliFile);
      core.info(`Downloaded ${fileName}`);
    } catch (downloadError) {
      core.warning(`Direct download failed: ${downloadError.message}. Trying git clone...`);

      // Fallback: clone with git
      const tempRepoDir = path.join(os.tmpdir(), 'veracode-repo');
      if (fs.existsSync(tempRepoDir)) {
        fs.rmSync(tempRepoDir, { recursive: true, force: true });
      }

      const githubToken = process.env.GITHUB_TOKEN;
      const repoUrl = githubToken
        ? `https://x-access-token:${githubToken}@github.com/AnjiOrg/veracode.git`
        : 'https://github.com/AnjiOrg/veracode.git';

      core.info('Cloning veracode repository...');
      let gitOutput = '';
      await exec.exec('git', ['clone', '--depth', '1', '--filter=blob:none', '--sparse', repoUrl, tempRepoDir], {
        cwd: os.tmpdir(),
        listeners: {
          stderr: (data) => {
            gitOutput += data.toString();
          }
        },
        ignoreReturnCode: true
      });

      await exec.exec('git', ['sparse-checkout', 'set', 'helper/cli'], {
        cwd: tempRepoDir,
        ignoreReturnCode: true
      });

      const sourceCliFile = path.join(tempRepoDir, 'helper', 'cli', fileName);
      if (!fs.existsSync(sourceCliFile)) {
        throw new Error(`CLI file not found at ${sourceCliFile}. Git output: ${gitOutput}`);
      }

      fs.copyFileSync(sourceCliFile, destCliFile);
      fs.rmSync(tempRepoDir, { recursive: true, force: true });
    }

    if (!fs.existsSync(destCliFile)) {
      throw new Error(`Failed to obtain CLI file at ${destCliFile}`);
    }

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
