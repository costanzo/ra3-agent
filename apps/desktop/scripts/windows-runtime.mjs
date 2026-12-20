import { cp, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import electron from 'electron';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

const desktop = resolve(import.meta.dirname, '..');
const icon = join(desktop, 'assets/icon.ico');
const manifest = join(desktop, 'package.json');
const filename = 'RA3-Agent.exe';

// Task Manager reads the executable's resources, independently of BrowserWindow.icon.
// Leave the npm runtime intact. Only development launches reuse a previous copy.
export async function prepareWindowsRuntime(stage) {
  const directory = stage ?? join(desktop, 'dist/windows');
  const output = join(directory, filename);
  if (!stage) {
    const cached = await stat(output).catch(() => null);
    const inputs = await Promise.all([electron, icon, manifest, import.meta.filename].map(file => stat(file)));
    if (cached && inputs.every(input => input.mtimeMs <= cached.mtimeMs)) return output;
  }

  const { productName, version } = JSON.parse(await readFile(manifest, 'utf8'));
  const exe = NtExecutable.from(await readFile(electron));
  const resources = NtExecutableResource.from(exe);
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
  const versions = Resource.VersionInfo.fromEntries(resources.entries);
  if (!groups.length || !versions.length) throw new Error('Missing Electron icon or version resources.');
  const images = Data.IconFile.from(await readFile(icon)).icons.map(item => item.data);
  for (const { id, lang } of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, images);
  }
  for (const info of versions) {
    for (const language of info.getAllLanguagesForStringValues()) {
      info.setStringValues(language, {
        ProductName: productName,
        FileDescription: productName,
        OriginalFilename: filename,
        InternalName: filename,
      });
      info.setProductVersion(version, language.lang);
      info.setFileVersion(version, language.lang);
    }
    info.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(exe);
  await cp(dirname(electron), directory, { recursive: true, filter: source => source !== electron });
  const temporary = output + '.' + process.pid + '.tmp';
  await writeFile(temporary, new Uint8Array(exe.generate()));
  await rename(temporary, output);
  return output;
}

if (process.argv[1] === import.meta.filename) {
  await prepareWindowsRuntime(process.argv[2]);
}
