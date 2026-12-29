'use strict';

const { constants, promises: fs } = require('node:fs');
const path = require('node:path');

async function copyLegacyRegistry(source, target) {
  try {
    await fs.access(source, constants.R_OK);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }

  await fs.mkdir(path.dirname(target), { recursive: true });
  try {
    await fs.copyFile(source, target, constants.COPYFILE_EXCL);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST' || error.code === 'ENOENT') return false;
    throw error;
  }
}

module.exports = { copyLegacyRegistry };
