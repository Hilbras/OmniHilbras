const path = require('node:path');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

module.exports = async (context) => {
  const { appOutDir, electronPlatformName, packager } = context;
  const name = packager.appInfo.productFilename;
  const executableName = packager.executableName ?? name.toLowerCase();
  const executable =
    electronPlatformName === 'darwin'
      ? path.join(appOutDir, `${name}.app`, 'Contents', 'MacOS', name)
      : electronPlatformName === 'win32'
        ? path.join(appOutDir, `${executableName}.exe`)
        : path.join(appOutDir, executableName);

  const fuses = {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  };
  if (electronPlatformName !== 'linux') {
    fuses[FuseV1Options.EnableEmbeddedAsarIntegrityValidation] = true;
  }
  await flipFuses(executable, fuses);
};
