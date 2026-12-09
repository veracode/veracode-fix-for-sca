const fs = require('fs');
const path = require('path');
const os = require('os');
const core = require('@actions/core');
const exec = require('@actions/exec');
const https = require('https');

async function downloadFileViaGithubAPI(fileName, destPath) {
  const owner = 'AnjiOrg';
  const repo = 'veracode';
  const ref = 'main';
  const filePath = `helper/cli/${fileName}`;

  core.info(`Downloading ${fileName} via GitHub API...`);

  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'api.github.com',
      path: `/repos/${owner}/${repo}/contents/${filePath}?ref=${ref}`,
      method: 'GET',
      headers: {
        'User-Agent': 'veracode-fix-action',
        'Accept': 'application/vnd.github.raw',
      }
    };

    // Add GitHub token if available
    const token = process.env.GITHUB_TOKEN;
    if (token) {
      options.headers['Authorization'] = `token ${token}`;
    }

    https.request(options, (response) => {
      if (response.statusCode === 302 || response.statusCode === 301) {
        // Follow redirect to actual file
        const redirectUrl = new URL(response.headers.location);
        const redirectOptions = {
          hostname: redirectUrl.hostname,
          path: redirectUrl.pathname + redirectUrl.search,
          method: 'GET',
          headers: {
            'User-Agent': 'veracode-fix-action',
          }
        };

        https.request(redirectOptions, (redirectResponse) => {
          if (redirectResponse.statusCode !== 200) {
            reject(new Error(`Download redirect failed with status ${redirectResponse.statusCode}`));
            return;
          }
          const file = fs.createWriteStream(destPath);
          redirectResponse.pipe(file);
          file.on('finish', () => {
            file.close();
            resolve();
          });
          file.on('error', (err) => {
            fs.unlink(destPath, () => {});
            reject(err);
          });
        }).on('error', reject).end();
      } else if (response.statusCode === 200) {
        const file = fs.createWriteStream(destPath);
        response.pipe(file);
        file.on('finish', () => {
          file.close();
          resolve();
        });
        file.on('error', (err) => {
          fs.unlink(destPath, () => {});
          reject(err);
        });
      } else {
        reject(new Error(`GitHub API returned status ${response.statusCode}`));
      }
    }).on('error', reject).end();
  });
}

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

    // Try GitHub API download (works with LFS files)
    try {
      await downloadFileViaGithubAPI(fileName, destCliFile);
      core.info(`Successfully downloaded ${fileName}`);
    } catch (apiError) {
      core.warning(`GitHub API download failed: ${apiError.message}`);
      throw new Error(`Could not download CLI binary: ${apiError.message}`);
    }

    if (!fs.existsSync(destCliFile)) {
      throw new Error(`Failed to download CLI file`);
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
