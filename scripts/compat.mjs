import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const HOST_PACKAGE_NAME = '@deepseek-ai/dsh-client-ui-conversation';
export const SUPPORTED_HOST_VERSION = '0.1.5-rc.2';
export const ORIGINAL_FRAGMENT = 'const chipTitle = pendingWorkspace?.title ?? (sessionId === void 0 ? void 0 : sessionWorkspace?.title ?? (workspaces.phase === "ready" || cwd === void 0 || cwd === "" ? void 0 : workspaceLabel(cwd)));';
export const PATCHED_FRAGMENT = 'const chipTitle = pendingWorkspace?.title ?? (sessionId === void 0 ? void 0 : sessionWorkspace?.title ?? (cwd === void 0 || cwd === "" ? void 0 : workspaceLabel(cwd)));';

const BACKUP_SUFFIX = '.chat-organizer-0.2.7.bak';

function countOccurrences(source, fragment) {
  return source.split(fragment).length - 1;
}

function packageRootFromArgument(argument) {
  if (argument === undefined) return findGlobalPackageRoot();

  const target = path.resolve(argument);
  if (!fs.existsSync(target)) throw new Error(`Путь не найден: ${target}`);
  const stat = fs.statSync(target);
  if (!stat.isDirectory()) {
    if (path.basename(target) !== 'client.js' || path.basename(path.dirname(target)) !== 'lib') {
      throw new Error('Передайте корень пакета dsh-client-ui-conversation или путь к его lib/client.js.');
    }
    return path.dirname(path.dirname(target));
  }

  if (path.basename(target) === 'lib') return path.dirname(target);
  return target;
}

function findGlobalPackageRoot() {
  let globalRoot;
  try {
    const npmCommand = process.platform === 'win32' ? 'cmd.exe' : 'npm';
    const npmArgs = process.platform === 'win32' ? ['/d', '/s', '/c', 'npm root -g'] : ['root', '-g'];
    globalRoot = execFileSync(npmCommand, npmArgs, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error('Не удалось определить глобальный npm-каталог. Передайте путь к установленному пакету dsh-client-ui-conversation.');
  }

  const candidates = [
    path.join(globalRoot, '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-conversation'),
    path.join(globalRoot, '@deepseek-ai', 'dsh-client-ui-conversation'),
  ].filter((candidate) => fs.existsSync(path.join(candidate, 'package.json')));

  if (candidates.length === 0) {
    throw new Error('В глобальном npm-каталоге не найден dsh-client-ui-conversation. Передайте путь к установленному пакету явно.');
  }
  if (candidates.length > 1) {
    throw new Error(`Найдено несколько пакетов dsh-client-ui-conversation; передайте нужный путь явно: ${candidates.join(', ')}`);
  }
  return candidates[0];
}

function readTarget(packageRoot) {
  const packageFile = path.join(packageRoot, 'package.json');
  let packageInfo;
  try {
    packageInfo = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
  } catch (error) {
    throw new Error(`Не удалось прочитать package.json в ${packageRoot}: ${error.message}`);
  }
  if (packageInfo.name !== HOST_PACKAGE_NAME) {
    throw new Error(`Ожидался ${HOST_PACKAGE_NAME}, найден ${String(packageInfo.name)} в ${packageFile}`);
  }
  if (packageInfo.version !== SUPPORTED_HOST_VERSION) {
    throw new Error(`Версия ${HOST_PACKAGE_NAME} ${String(packageInfo.version)} не поддерживается. Проверена только ${SUPPORTED_HOST_VERSION}; файл не изменён.`);
  }

  const bundlePath = path.join(packageRoot, 'lib', 'client.js');
  let source;
  try {
    source = fs.readFileSync(bundlePath, 'utf8');
  } catch (error) {
    throw new Error(`Не удалось прочитать browser bundle ${bundlePath}: ${error.message}`);
  }
  const backupPath = `${bundlePath}${BACKUP_SUFFIX}`;
  const originalCount = countOccurrences(source, ORIGINAL_FRAGMENT);
  const patchedCount = countOccurrences(source, PATCHED_FRAGMENT);

  if (originalCount === 1 && patchedCount === 0) {
    if (!fs.existsSync(backupPath)) return { packageInfo, bundlePath, backupPath, source, state: 'not-applied' };
    const backup = readBackup(backupPath);
    if (backup !== source) throw new Error(`Резервная копия не совпадает с текущим исходным bundle: ${backupPath}. Файл не изменён.`);
    return { packageInfo, bundlePath, backupPath, source, state: 'restored' };
  }

  if (originalCount === 0 && patchedCount === 1) {
    if (!fs.existsSync(backupPath)) {
      throw new Error(`Патч уже присутствует, но backup не найден: ${backupPath}. Автоматическое восстановление невозможно.`);
    }
    const backup = readBackup(backupPath);
    if (countOccurrences(backup, ORIGINAL_FRAGMENT) !== 1
      || countOccurrences(backup, PATCHED_FRAGMENT) !== 0
      || backup.replace(ORIGINAL_FRAGMENT, PATCHED_FRAGMENT) !== source) {
      throw new Error(`Backup не соответствует текущему патчу: ${backupPath}. Файл не изменён.`);
    }
    return { packageInfo, bundlePath, backupPath, source, backup, state: 'applied' };
  }

  throw new Error(`Browser bundle не совпадает с проверенным фрагментом ${SUPPORTED_HOST_VERSION} (original=${originalCount}, patched=${patchedCount}). Файл не изменён.`);
}

function readBackup(backupPath) {
  try {
    return fs.readFileSync(backupPath, 'utf8');
  } catch (error) {
    throw new Error(`Не удалось прочитать backup ${backupPath}: ${error.message}`);
  }
}

function replaceFile(filePath, contents) {
  const stat = fs.statSync(filePath);
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, contents, { encoding: 'utf8', mode: stat.mode, flag: 'wx' });
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    try { fs.unlinkSync(temporaryPath); } catch { /* no temporary file remains */ }
    throw new Error(`Не удалось заменить ${filePath}: ${error.message}. Закройте DSH и повторите команду.`);
  }
}

export function checkCompatibilityPatch(packageRootOrBundlePath) {
  const target = packageRootFromArgument(packageRootOrBundlePath);
  return readTarget(target);
}

export function applyCompatibilityPatch(packageRootOrBundlePath) {
  const target = packageRootFromArgument(packageRootOrBundlePath);
  const current = readTarget(target);
  if (current.state === 'applied') return { ...current, changed: false };

  if (current.state === 'not-applied') {
    try {
      fs.copyFileSync(current.bundlePath, current.backupPath, fs.constants.COPYFILE_EXCL);
    } catch (error) {
      throw new Error(`Не удалось создать backup ${current.backupPath}: ${error.message}. Исходный файл не изменён.`);
    }
  }

  replaceFile(current.bundlePath, current.source.replace(ORIGINAL_FRAGMENT, PATCHED_FRAGMENT));
  const updated = readTarget(target);
  if (updated.state !== 'applied') throw new Error('После записи проверенный compat-патч не обнаружен.');
  return { ...updated, changed: true };
}

export function restoreCompatibilityPatch(packageRootOrBundlePath) {
  const target = packageRootFromArgument(packageRootOrBundlePath);
  const current = readTarget(target);
  if (current.state !== 'applied') return { ...current, changed: false };

  replaceFile(current.bundlePath, current.backup);
  const restored = readTarget(target);
  if (restored.state !== 'restored') throw new Error('После восстановления исходный bundle не прошёл проверку.');
  return { ...restored, changed: true };
}

function printState(command, result) {
  const location = result.bundlePath;
  const version = result.packageInfo.version;
  if (command === 'apply') {
    console.log(result.changed
      ? `Патч применён к ${HOST_PACKAGE_NAME} ${version}. Backup: ${result.backupPath}`
      : `Патч уже применён к ${HOST_PACKAGE_NAME} ${version}. Backup: ${result.backupPath}`);
    if (result.changed) console.log('Перезапустите DSH, чтобы браузер загрузил изменённый bundle.');
    return;
  }
  if (command === 'restore') {
    console.log(result.changed
      ? `Исходный bundle восстановлен из ${result.backupPath}. Backup оставлен на месте.`
      : `Патч не применён; bundle уже исходный: ${location}`);
    if (result.changed) console.log('Перезапустите DSH, чтобы браузер загрузил восстановленный bundle.');
    return;
  }
  console.log(`Проверен ${HOST_PACKAGE_NAME} ${version}: ${result.state}; ${location}`);
}

function printUsage() {
  console.log('Использование: node scripts/compat.mjs <check|apply|restore> [package-root|path-to-lib/client.js]');
  console.log('Без пути скрипт ищет пакет в глобальном npm-каталоге.');
}

function main(argv) {
  const [command, target] = argv;
  if (command === '--help' || command === '-h' || command === undefined) {
    printUsage();
    return;
  }
  if (!['check', 'apply', 'restore'].includes(command)) {
    printUsage();
    throw new Error(`Неизвестная команда: ${command}`);
  }
  const result = command === 'apply'
    ? applyCompatibilityPatch(target)
    : command === 'restore'
      ? restoreCompatibilityPatch(target)
      : checkCompatibilityPatch(target);
  printState(command, result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`chat-organizer compat: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
